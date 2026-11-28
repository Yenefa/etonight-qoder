import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseCsv } from "./lib/vendor-schema.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const tracked = [
  "data/vendors.csv",
  "data/restaurants.json",
  "data/campus.json",
  "data/campuses.json",
  "data/campaigns.json",
];
const syncedOutputs = [
  "public/catalog.json",
  "public/campus.json",
  "public/campuses.json",
  "public/campaigns.json",
  "sites/functions/app/catalog.mjs",
  "sites/functions/app/campuses.mjs",
  "sites/functions/app/campaigns.mjs",
];

function baseline(row) {
  return createHash("sha256").update(JSON.stringify([
    String(row.price ?? ""),
    String(row.price_max ?? ""),
    String(row.hours ?? ""),
  ])).digest("hex");
}

async function fixture() {
  const directory = await mkdtemp(resolve(tmpdir(), "workbench-test-"));
  await mkdir(resolve(directory, "data"), { recursive: true });
  await mkdir(resolve(directory, "public"), { recursive: true });
  await mkdir(resolve(directory, "sites/functions"), { recursive: true });
  await Promise.all([
    cp(resolve(root, "scripts"), resolve(directory, "scripts"), { recursive: true }),
    cp(resolve(root, "public/images"), resolve(directory, "public/images"), { recursive: true }),
    cp(resolve(root, "sites/functions/app"), resolve(directory, "sites/functions/app"), { recursive: true }),
    ...["vendors.csv", "restaurants.json", "campus.json", "campuses.json", "campaigns.json"].map((file) =>
      cp(resolve(root, "data", file), resolve(directory, "data", file)),
    ),
  ]);
  return directory;
}

function run(directory, record) {
  const path = resolve(directory, "data", "record.json");
  const write = spawnSync(process.execPath, ["--input-type=module", "-e",
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(path)}, ${JSON.stringify(JSON.stringify(record))});`,
  ], { cwd: root, encoding: "utf8" });
  assert.equal(write.status, 0, write.stderr);
  const result = spawnSync(process.execPath, ["scripts/workbench.mjs", "backfill", `--record=${path}`], {
    cwd: directory,
    encoding: "utf8",
  });
  const payload = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
  return { ...payload, status: result.status };
}

async function rowById(directory, id) {
  const rows = parseCsv(await readFile(resolve(directory, "data/vendors.csv"), "utf8"));
  return rows.find((row) => row.id === id);
}

async function snapshot(directory) {
  const files = [...tracked, ...syncedOutputs];
  return Promise.all(files.map(async (file) => {
    try {
      return await readFile(resolve(directory, file), "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }));
}

async function withFixture(runTest) {
  const directory = await fixture();
  try {
    await runTest(directory);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}

function requestFor(row, patch, preview = false) {
  return { preview, rows: [{ id: row.id, baseline: baseline(row), patch }] };
}

test("list includes the same baseline used by batch validation", async () => {
  await withFixture(async (directory) => {
    const result = spawnSync(process.execPath, ["scripts/workbench.mjs", "list"], { cwd: directory, encoding: "utf8" });
    const payload = JSON.parse(result.stdout.trim());
    const row = payload.vendors.find((item) => item.id === "west-02");
    assert.equal(row.backfill_baseline, baseline(row));
  });
});

test("preview reports sparse field changes without writing", async () => {
  await withFixture(async (directory) => {
    const row = await rowById(directory, "west-02");
    const untouched = await rowById(directory, "west-03");
    const before = await snapshot(directory);
    const request = requestFor(row, { price: "18", hours: "每天 10:00-22:00" }, true);
    request.rows.push({ id: untouched.id, baseline: baseline(untouched), patch: {} });
    const result = run(directory, request);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.preview, true);
    assert.deepEqual(result.changes, [
      { id: "west-02", name: row.name, fields: [
        { field: "price", label: "价格", before: "", after: "18" },
        { field: "hours", label: "营业时间", before: "", after: "每天 10:00-22:00" },
      ] },
    ]);
    assert.deepEqual(await snapshot(directory), before);
  });
});

test("apply updates one batch through the catalog gate exactly once and leaves omitted fields unchanged", async () => {
  await withFixture(async (directory) => {
    const row = await rowById(directory, "west-02");
    const counter = resolve(directory, "data/import-count.txt");
    const importer = resolve(directory, "scripts/import-vendors.mjs");
    await writeFile(importer, `${await readFile(importer, "utf8")}\nawait (await import("node:fs/promises")).appendFile(${JSON.stringify(counter)}, "import\\n");\n`, "utf8");
    const result = run(directory, requestFor(row, { price: "18", hours: "每天 10:00-22:00" }));
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.count, 1);
    assert.equal(await readFile(counter, "utf8"), "import\n");
    const updated = await rowById(directory, "west-02");
    assert.equal(updated.price, "18");
    assert.equal(updated.hours, "每天 10:00-22:00");
    assert.equal(updated.price_max, row.price_max);
    assert.equal(updated.name, row.name);
    assert.equal(updated.demo, row.demo);
    const catalog = JSON.parse(await readFile(resolve(directory, "data/restaurants.json"), "utf8"));
    const vendor = catalog.find((item) => item.id === "west-02");
    assert.equal(vendor.price, 18);
    assert.equal(vendor.hours[0].open, "10:00");
    const stale = run(directory, requestFor(row, { price: "19" }));
    assert.equal(stale.ok, false);
    assert.match(stale.errors.join("；"), /基线|已变化/);
  });
});

test("duplicate ids, unknown ids, unsupported fields and invalid values reject the whole batch", async () => {
  await withFixture(async (directory) => {
    const row = await rowById(directory, "west-02");
    const other = await rowById(directory, "west-03");
    const before = await snapshot(directory);
    const valid = { id: row.id, baseline: baseline(row), patch: { price: "18" } };
    const invalidCases = [
      { record: { preview: false, rows: [valid, valid] }, error: /重复/ },
      { record: { preview: false, rows: [{ ...valid, id: "missing-vendor" }] }, error: /不存在/ },
      { record: { preview: false, rows: [{ ...valid, id: "missing-vendor", patch: {} }] }, error: /不存在/ },
      { record: { preview: false, rows: [valid, { ...valid, patch: {} }] }, error: /重复/ },
      { record: { preview: false, rows: [{ ...valid, baseline: "bad", patch: {} }] }, error: /基线/ },
      { record: { preview: false, rows: [{ ...valid, patch: { latitude: "34.7" } }] }, error: /不支持/ },
      { record: { preview: false, rows: [{ ...valid, patch: { price: "-1" } }] }, error: /非负整数/ },
      { record: { preview: false, rows: [{ ...valid, patch: { price: "12.5" } }] }, error: /整数/ },
      { record: { preview: false, rows: [{ ...valid, patch: { hours: "十点到十点" } }] }, error: /营业时间/ },
      { record: { preview: false, rows: [{ ...valid, patch: { hours: ";" } }] }, error: /营业时间/ },
      { record: { preview: false, rows: [{ ...valid, patch: { hours: "；" } }] }, error: /营业时间/ },
      { record: { preview: false, rows: [{ ...valid, patch: { hours: "每天 10:00-22:00;" } }] }, error: /营业时间/ },
      { record: { preview: false, rows: [valid, { id: other.id, baseline: baseline(other), patch: { hours: "坏时间" } }] }, error: /营业时间/ },
    ];
    for (const { record, error } of invalidCases) {
      const result = run(directory, record);
      assert.equal(result.ok, false, JSON.stringify(record));
      assert.equal(result.status, 1);
      assert.match(result.errors.join("；"), error);
      assert.deepEqual(await snapshot(directory), before);
    }
  });
});

test("preview requires an explicit boolean so malformed flags cannot write", async () => {
  for (const preview of [undefined, null, "true", "false", 0, 1]) {
    await withFixture(async (directory) => {
      const row = await rowById(directory, "west-02");
      const before = await snapshot(directory);
      const request = requestFor(row, { price: "18" }, false);
      if (preview === undefined) delete request.preview;
      else request.preview = preview;
      const result = run(directory, request);
      assert.equal(result.ok, false, JSON.stringify({ preview, result }));
      assert.match(result.errors.join("；"), /预览标志|布尔/);
      assert.deepEqual(await snapshot(directory), before);
    });
  }
});

test("a failure after every sync write restores generated outputs and removes newly created ones", async () => {
  await withFixture(async (directory) => {
    const row = await rowById(directory, "west-02");
    const created = resolve(directory, "public/campaigns.json");
    const before = await snapshot(directory);
    const sync = resolve(directory, "scripts/sync-catalog.mjs");
    await writeFile(sync, `${await readFile(sync, "utf8")}\nprocess.exit(1);\n`, "utf8");
    const result = run(directory, requestFor(row, { price: "18" }));
    assert.equal(result.ok, false);
    assert.match(result.errors.join("；"), /保存失败|同步/);
    assert.deepEqual(await snapshot(directory), before);
    await assert.rejects(readFile(created), { code: "ENOENT" });
  });
});

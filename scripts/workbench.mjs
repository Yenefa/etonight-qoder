// Local merchant workbench used by the admin page.
// Edits data/vendors.csv through the same validation gate as publishing, then
// refreshes data/restaurants.json and the generated catalog copies.
//
//   node scripts/workbench.mjs list
//   node scripts/workbench.mjs save --record=<json>
//   node scripts/workbench.mjs delete --id=<vendor-id>
import { createHash } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CSV_COLUMNS, parseCsv, parseHours, toCsv, todayIso } from "./lib/vendor-schema.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const csvPath = resolve(root, "data/vendors.csv");
const catalogPath = resolve(root, "data/restaurants.json");
const campusPath = resolve(root, "data/campus.json");
const campusesPath = resolve(root, "data/campuses.json");
const candidateCsv = resolve(root, "data/.workbench-vendors.csv");
const candidateCatalog = resolve(root, "data/.workbench-restaurants.json");
const syncedPaths = [
  "public/catalog.json",
  "public/campus.json",
  "public/campuses.json",
  "public/campaigns.json",
  "sites/functions/app/catalog.mjs",
  "sites/functions/app/campuses.mjs",
  "sites/functions/app/campaigns.mjs",
].map((file) => resolve(root, file));

const command = process.argv[2] || "list";
const option = (name) => {
  const prefix = `--${name}=`;
  const found = process.argv.slice(3).find((arg) => arg.startsWith(prefix));
  return found ? found.slice(prefix.length) : null;
};

function emit(payload, code = 0) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
  process.exit(code);
}

function fail(messages) {
  emit({ ok: false, errors: Array.isArray(messages) ? messages : [messages] }, 1);
}

function readJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

function runNode(args) {
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim();
  return { ok: result.status === 0, output };
}

function splitMessages(output) {
  return String(output ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function summarizeRun(output) {
  const lines = splitMessages(output);
  const errors = lines.filter((line) => line.startsWith("错误"));
  const warnings = lines.filter((line) => line.startsWith("警告"));
  const last = [...lines].reverse().find((line) => !line.startsWith("警告")) || "";
  return {
    summary: String(last)
      .replaceAll(candidateCatalog, catalogPath)
      .replaceAll(catalogPath, "data/restaurants.json"),
    errors,
    warnings: warnings.slice(0, 8),
    warningCount: warnings.length,
  };
}

function campusIdsOf(id, campuses, campusDoc) {
  const ids = [];
  for (const item of campuses) {
    if (Array.isArray(item?.catalogIds) && item.catalogIds.includes(id)) ids.push(item.id);
  }
  if (
    campusDoc &&
    Array.isArray(campusDoc.catalogIds) &&
    campusDoc.catalogIds.includes(id) &&
    !ids.includes(campusDoc.id)
  ) {
    ids.push(campusDoc.id);
  }
  return ids;
}

async function loadState() {
  const csvText = await readFile(csvPath, "utf8");
  const rows = parseCsv(csvText);
  const campuses = readJson(campusesPath, []);
  const campusDoc = readJson(campusPath, null);
  return { csvText, rows, campuses, campusDoc };
}

function listCommand() {
  const { rows, campuses, campusDoc } = readJsonSyncState();
  const vendors = rows.map((row) => ({
    ...row,
    campusIds: campusIdsOf(row.id, campuses, campusDoc),
    backfill_baseline: backfillBaseline(row),
  }));
  return {
    ok: true,
    vendors,
    campuses: (Array.isArray(campuses) ? campuses : []).map((item) => ({
      id: item.id,
      name: item.name,
      regions: item.regions ?? [],
      categories: item.categories ?? [],
      vendorCount: Array.isArray(item.catalogIds) ? item.catalogIds.length : 0,
    })),
    counts: {
      total: vendors.length,
      enabled: vendors.filter((row) => String(row.enabled ?? "true") !== "false").length,
      demo: vendors.filter((row) => String(row.demo) === "true").length,
      stall: vendors.filter((row) => row.kind === "stall").length,
    },
  };
}

function readJsonSyncState() {
  const rows = parseCsv(readFileSync(csvPath, "utf8"));
  return {
    rows,
    campuses: readJson(campusesPath, []),
    campusDoc: readJson(campusPath, null),
  };
}

const FIELD_MAP = [
  ["name", "name"],
  ["kind", "kind"],
  ["region", "region"],
  ["category", "category"],
  ["price", "price"],
  ["priceMax", "price_max"],
  ["description", "description"],
  ["locationLabel", "location_label"],
  ["address", "address"],
  ["floor", "floor"],
  ["window", "window"],
  ["hours", "hours"],
  ["hoursNote", "hours_note"],
  ["locationPrecision", "location_precision"],
  ["locationNote", "location_note"],
  ["latitude", "latitude"],
  ["longitude", "longitude"],
  ["coordSystem", "coord_system"],
  ["coordSource", "coord_source"],
  ["accuracyM", "accuracy_m"],
  ["image", "image"],
  ["photoCredit", "photo_credit"],
  ["photoLicense", "photo_license"],
  ["photoTakenAt", "photo_taken_at"],
  ["verificationStatus", "verification_status"],
  ["verificationMethod", "verification_method"],
  ["verificationSource", "verification_source"],
  ["verifiedAt", "verified_at"],
  ["amapPoiId", "amap_poi_id"],
];

function nextId(kind, rows) {
  const prefix = kind === "stall" ? "stall" : kind === "canteen" ? "canteen" : "shop";
  const pattern = new RegExp(`^${prefix}-(\\d+)$`);
  let max = 0;
  for (const row of rows) {
    const match = String(row.id ?? "").match(pattern);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `${prefix}-${String(max + 1).padStart(2, "0")}`;
}

function addToCampus(list, campusId, id) {
  for (const item of list) {
    if (!item || item.id !== campusId) continue;
    if (!Array.isArray(item.catalogIds)) item.catalogIds = [];
    if (!item.catalogIds.includes(id)) item.catalogIds.push(id);
  }
}

async function applyCandidate({ rows, campuses, campusDoc, campusId, id }) {
  await writeFile(candidateCsv, toCsv(rows, CSV_COLUMNS), "utf8");
  const imported = runNode([
    "scripts/import-vendors.mjs",
    `--input=${candidateCsv}`,
    `--output=${candidateCatalog}`,
  ]);
  if (!imported.ok) {
    await cleanup();
    return { ok: false, report: summarizeRun(imported.output) };
  }

  const backups = {
    csv: existsSync(csvPath) ? readFileSync(csvPath, "utf8") : null,
    catalog: existsSync(catalogPath) ? readFileSync(catalogPath, "utf8") : null,
    campus: existsSync(campusPath) ? readFileSync(campusPath, "utf8") : null,
    campuses: existsSync(campusesPath) ? readFileSync(campusesPath, "utf8") : null,
    synced: syncedPaths.map((path) => existsSync(path) ? readFileSync(path, "utf8") : null),
  };

  if (campusId) addToCampus(campuses, campusId, id);
  if (campusDoc && campusId && campusDoc.id === campusId) addToCampus([campusDoc], campusId, id);

  try {
    await rename(candidateCsv, csvPath);
    await rename(candidateCatalog, catalogPath);
    await writeFile(campusesPath, JSON.stringify(campuses, null, 2), "utf8");
    if (campusDoc) await writeFile(campusPath, JSON.stringify(campusDoc, null, 2), "utf8");

    const synced = runNode(["scripts/sync-catalog.mjs"]);
    if (!synced.ok) {
      const report = summarizeRun(synced.output);
      const rollbackErrors = await restore(backups);
      if (rollbackErrors.length) report.errors.push(`回滚失败：${rollbackErrors.join("；")}`);
      return { ok: false, report };
    }
    return { ok: true, report: summarizeRun(imported.output) };
  } catch (error) {
    const report = { summary: "", errors: [String(error?.message ?? error)], warnings: [], warningCount: 0 };
    const rollbackErrors = await restore(backups);
    if (rollbackErrors.length) report.errors.push(`回滚失败：${rollbackErrors.join("；")}`);
    return { ok: false, report };
  } finally {
    await cleanup();
  }
}

async function restore(backups) {
  const targets = [
    [csvPath, backups.csv],
    [catalogPath, backups.catalog],
    [campusPath, backups.campus],
    [campusesPath, backups.campuses],
    ...syncedPaths.map((path, index) => [path, backups.synced[index]]),
  ];
  const errors = [];
  for (const [path, content] of targets) {
    try {
      if (content === null || content === undefined) await unlink(path);
      else await writeFile(path, content, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") errors.push(`${path}: ${error.message}`);
    }
  }
  return errors;
}

async function cleanup() {
  for (const path of [candidateCsv, candidateCatalog]) {
    try {
      await unlink(path);
    } catch {
      /* already gone */
    }
  }
}

async function saveCommand() {
  const recordPath = option("record");
  if (!recordPath) return fail("缺少 --record 参数");
  let record;
  try {
    record = JSON.parse(await readFile(recordPath, "utf8"));
  } catch {
    return fail("记录内容不是有效 JSON");
  }
  const { rows, campuses, campusDoc } = await loadState();
  const editingId = String(record.id ?? "").trim();
  const index = editingId ? rows.findIndex((row) => row.id === editingId) : -1;

  const kind = String(record.kind ?? (index >= 0 ? rows[index].kind : "shop"));
  const id = editingId || nextId(kind, rows);
  if (rows.some((row, rowIndex) => row.id === id && rowIndex !== index)) return fail(`商家 id ${id} 已存在`);

  const row = index >= 0 ? { ...rows[index] } : { currency: "CNY", enabled: "true" };
  for (const [key, column] of FIELD_MAP) {
    if (Object.prototype.hasOwnProperty.call(record, key)) {
      row[column] = record[key] == null ? "" : String(record[key]);
    }
  }
  if (Array.isArray(record.tags)) row.tags = record.tags.join("|");
  else if (typeof record.tags === "string") row.tags = record.tags;
  if (Array.isArray(record.servesRecipes)) row.serves_recipes = record.servesRecipes.join("|");

  const demo = Boolean(record.demo);
  row.id = id;
  row.demo = demo ? "true" : "false";
  row.enabled = record.enabled === false ? "false" : "true";
  row.currency = row.currency || "CNY";
  if (!row.photo_credit && !demo) row.photo_credit = "本人拍摄";
  if (!row.photo_license && !demo) row.photo_license = "本人拍摄，授权本项目使用";
  if (!row.photo_taken_at && !demo) row.photo_taken_at = todayIso();
  if (!row.image_kind) row.image_kind = demo ? "illustrative-food-photo" : "on-site-photo";
  if (demo) row.verification_status = "demo";
  else if (!row.verification_status) row.verification_status = "pending";

  if (index >= 0) rows[index] = row;
  else rows.push(row);

  const campusId =
    String(record.campusId ?? "").trim() ||
    campusIdsOf(id, campuses, campusDoc)[0] ||
    (Array.isArray(campuses) && campuses[0]?.id) ||
    (campusDoc?.id ?? "");

  const applied = await applyCandidate({ rows, campuses, campusDoc, campusId, id });
  if (!applied.ok) {
    return fail(applied.report.errors.length ? applied.report.errors : [applied.report.summary || "保存失败"]);
  }
  return emit({
    ok: true,
    id,
    created: index < 0,
    campusId,
    summary: applied.report.summary,
    warnings: applied.report.warnings,
    warningCount: applied.report.warningCount,
  });
}

async function deleteCommand() {
  const id = option("id");
  if (!id) return fail("缺少 --id 参数");
  const { rows, campuses, campusDoc } = await loadState();
  const index = rows.findIndex((row) => row.id === id);
  if (index < 0) return fail(`商家 ${id} 不存在`);
  rows.splice(index, 1);
  for (const list of [campuses, campusDoc ? [campusDoc] : []]) {
    for (const item of list) {
      if (!Array.isArray(item?.catalogIds)) continue;
      item.catalogIds = item.catalogIds.filter((value) => value !== id);
    }
  }
  const applied = await applyCandidate({ rows, campuses, campusDoc, campusId: null, id });
  if (!applied.ok) {
    return fail(applied.report.errors.length ? applied.report.errors : [applied.report.summary || "删除失败"]);
  }
  return emit({ ok: true, id, summary: applied.report.summary, warnings: applied.report.warnings, warningCount: applied.report.warningCount });
}

const BACKFILL_FIELDS = [
  ["price", "price", "价格"],
  ["priceMax", "price_max", "价格上限"],
  ["hours", "hours", "营业时间"],
];

function backfillBaseline(row) {
  return createHash("sha256").update(JSON.stringify([
    String(row.price ?? "").trim(),
    String(row.price_max ?? "").trim(),
    String(row.hours ?? "").trim(),
  ])).digest("hex");
}

function backfillDisplay(row, column) {
  const value = String(row[column] ?? "").trim();
  return ["price", "price_max"].includes(column) && Number(value) === 0 ? "" : value;
}

function backfillValue(key, value) {
  if (!["string", "number"].includes(typeof value)) throw new Error("补数必须是文本或数字");
  const text = String(value).trim();
  if (!text) return "";
  if (key === "hours") {
    const parts = text.split(/[;；]/).map((part) => part.trim());
    if (parts.some((part) => !part)) throw new Error("营业时间不能包含空分段");
    parseHours(text);
    return text;
  }
  if (!/^\d+$/.test(text)) throw new Error("价格和价格上限必须是非负整数");
  const number = Number(text);
  if (!Number.isSafeInteger(number)) throw new Error("价格和价格上限必须是非负整数");
  return String(number);
}

async function backfillCommand() {
  const recordPath = option("record");
  if (!recordPath) return fail("缺少 --record 参数");
  let record;
  try {
    record = JSON.parse(await readFile(recordPath, "utf8"));
  } catch {
    return fail("记录内容不是有效 JSON");
  }
  if (typeof record?.preview !== "boolean") return fail("补数预览标志必须为布尔值");
  if (!record || !Array.isArray(record.rows) || !record.rows.length)
    return fail("补数清单不能为空");
  if (record.rows.length > 500) return fail("一次最多补数 500 家商家");
  const { rows, campuses, campusDoc } = await loadState();
  const seen = new Set();
  const changes = [];
  const nextRows = rows.map((row) => ({ ...row }));

  for (const item of record.rows) {
    const id = String(item?.id ?? "").trim();
    if (!id) return fail("商家ID 不能为空");
    if (seen.has(id)) return fail(`商家ID ${id} 重复`);
    seen.add(id);
    const index = rows.findIndex((row) => row.id === id);
    if (index < 0) return fail(`商家 ${id} 不存在`);
    if (typeof item.baseline !== "string" || !/^[a-f0-9]{64}$/.test(item.baseline))
      return fail(`商家 ${id} 缺少有效补数基线`);
    if (item.baseline !== backfillBaseline(rows[index]))
      return fail(`商家 ${id} 的价格或营业时间已变化，请重新导出清单`);
    if (!item.patch || typeof item.patch !== "object" || Array.isArray(item.patch))
      return fail(`商家 ${id} 的补数格式不正确`);
    const allowed = new Set(BACKFILL_FIELDS.map(([key]) => key));
    if (Object.keys(item.patch).some((key) => !allowed.has(key)))
      return fail(`商家 ${id} 包含不支持的补数字段`);

    const fields = [];
    for (const [key, column, label] of BACKFILL_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(item.patch, key)) continue;
      let value;
      try {
        value = backfillValue(key, item.patch[key]);
      } catch (error) {
        return fail(`商家 ${id}：${error.message}`);
      }
      if (!value || value === String(rows[index][column] ?? "").trim()) continue;
      nextRows[index][column] = value;
      fields.push({ field: key, label, before: backfillDisplay(rows[index], column), after: value });
    }
    if (!fields.length) continue;
    const price = Number(nextRows[index].price);
    const priceMax = Number(nextRows[index].price_max);
    if (price > 0 && priceMax > 0 && priceMax < price)
      return fail(`商家 ${id}：价格上限不能低于价格`);
    changes.push({ id, name: rows[index].name, fields });
  }

  if (!changes.length) return fail("补数清单没有需要更新的字段");
  if (record.preview === true) {
    return emit({ ok: true, preview: true, count: changes.length, changes });
  }
  const applied = await applyCandidate({ rows: nextRows, campuses, campusDoc, campusId: null, id: null });
  if (!applied.ok) {
    return fail(applied.report.errors.length ? applied.report.errors : [applied.report.summary || "保存失败"]);
  }
  return emit({
    ok: true,
    preview: false,
    count: changes.length,
    changes,
    summary: applied.report.summary,
    warnings: applied.report.warnings,
    warningCount: applied.report.warningCount,
  });
}

try {
  if (command === "list") emit(listCommand());
  else if (command === "save") await saveCommand();
  else if (command === "delete") await deleteCommand();
  else if (command === "backfill") await backfillCommand();
  else fail(`未知命令：${command}`);
} catch (error) {
  await cleanup();
  fail(String(error?.stack ?? error));
}

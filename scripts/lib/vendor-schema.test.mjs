import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import {
  formatHours,
  normalizeVendor,
  parseCsv,
  parseHours,
  toCsv,
  validateCampus,
  validateVendors,
  vendorToRow,
} from "./vendor-schema.mjs";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const publicDir = resolve(root, "public");
const campus = JSON.parse(
  readFileSync(new URL("../../tests/fixtures/campus.pilot.json", import.meta.url), "utf8"),
);
const pilot = JSON.parse(
  readFileSync(new URL("../../tests/fixtures/catalog.pilot.json", import.meta.url), "utf8"),
);
const clone = (value) => structuredClone(value);

test("CSV handles BOM, quotes, commas and embedded newlines", () => {
  const csv =
    "\uFEFFid,name,description\r\n" +
    'x-1,"小馆, 东门","第一行\n第二行"\r\n' +
    'x-2,"他说""好吃""",普通描述\r\n';
  const rows = parseCsv(csv);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].name, "小馆, 东门");
  assert.equal(rows[0].description, "第一行\n第二行");
  assert.equal(rows[1].name, '他说"好吃"');
});

test("CSV round-trips a normalized vendor", () => {
  const row = vendorToRow(pilot[0]);
  const csv = toCsv([row]);
  const parsed = parseCsv(csv)[0];
  const { vendor } = normalizeVendor(parsed);
  assert.equal(vendor.id, pilot[0].id);
  assert.equal(vendor.kind, "shop");
  assert.equal(vendor.priceMax, 22);
  assert.deepEqual(vendor.servesRecipeIds, pilot[0].servesRecipeIds);
  assert.equal(vendor.hours[0].open, "10:00");
  assert.equal(vendor.coordinates.source, "manual_pin");
});

test("hours parse single, split and overnight windows", () => {
  assert.deepEqual(parseHours("每天 10:00-22:00"), [
    { days: [0, 1, 2, 3, 4, 5, 6], open: "10:00", close: "22:00" },
  ]);
  const split = parseHours("1-5 10:30-13:30; 1-5 17:00-20:30");
  assert.equal(split.length, 2);
  assert.deepEqual(split[0].days, [1, 2, 3, 4, 5]);
  assert.deepEqual(parseHours("6 22:00-02:00")[0], {
    days: [6],
    open: "22:00",
    close: "02:00",
  });
  assert.equal(formatHours(split), "1，2，3，4，5 10:30-13:30; 1，2，3，4，5 17:00-20:30");
  assert.throws(() => parseHours("明天 10:00-22:00"));
  assert.throws(() => parseHours("每天 25:00-26:00"));
  assert.throws(() => parseHours("每天 10:00-10:00"));
});

test("pilot fixture passes validation", () => {
  const report = validateVendors(pilot, {
    campus,
    publicDir,
    today: "2026-11-18",
  });
  assert.deepEqual(report.errors, []);
  assert.ok(report.warnings.some((warning) => warning.includes("pilot-pending")));
});

test("duplicate ids and unknown regions/types are rejected", () => {
  const duplicate = [...clone(pilot), clone(pilot[0])];
  const dupReport = validateVendors(duplicate, {
    campus,
    publicDir,
    today: "2026-11-18",
  });
  assert.ok(dupReport.errors.some((error) => error.includes("id 重复")));

  const unknown = clone(pilot);
  unknown[0].region = "火星基地";
  unknown[0].category = "外星菜";
  const unknownReport = validateVendors(unknown, {
    campus,
    publicDir,
    today: "2026-11-18",
  });
  assert.ok(unknownReport.errors.some((error) => error.includes("region")));
  assert.ok(unknownReport.errors.some((error) => error.includes("category")));
});

test("stalls must use gate/landmark and explain their location", () => {
  const stall = clone(pilot);
  stall[1].locationPrecision = "storefront";
  stall[1].locationNote = null;
  const report = validateVendors(stall, {
    campus,
    publicDir,
    today: "2026-11-18",
  });
  assert.ok(report.errors.some((error) => error.includes("摊位 locationPrecision")));
  assert.ok(report.errors.some((error) => error.includes("locationNote")));
});

test("verified records need a source, a real date and no demo flag", () => {
  const broken = clone(pilot);
  broken[0].verification.source = null;
  broken[0].verification.verifiedAt = "2099-01-01";
  broken[1].demo = true;
  const report = validateVendors(broken, {
    campus,
    publicDir,
    today: "2026-11-18",
  });
  assert.ok(report.errors.some((error) => error.includes("缺少核实来源")));
  assert.ok(report.errors.some((error) => error.includes("晚于今天")));
  assert.ok(report.errors.some((error) => error.includes("demo=true")));
});

test("coordinates require source/precision and warn outside campus bounds", () => {
  const chip = clone(pilot);
  chip[0].coordinates.accuracyMeters = null;
  chip[1].coordinates.latitude = 35.5;
  const report = validateVendors(chip, {
    campus,
    publicDir,
    today: "2026-11-18",
  });
  assert.ok(report.errors.some((error) => error.includes("accuracy_m")));
  assert.ok(report.warnings.some((error) => error.includes("campus.bounds")));
});

test("prices, images and photo licensing are enforced", () => {
  const broken = clone(pilot);
  broken[0].priceMax = 5;
  broken[1].image = "/images/does-not-exist.jpg";
  broken[2].imageSource.license = null;
  const report = validateVendors(broken, {
    campus,
    publicDir,
    today: "2026-11-18",
  });
  assert.ok(report.errors.some((error) => error.includes("priceMax")));
  assert.ok(report.errors.some((error) => error.includes("图片不存在")));
  assert.ok(report.errors.some((error) => error.includes("photo_license")));
});

test("normalizeVendor separates disabled rows and rejects half coordinates", () => {
  const row = vendorToRow(pilot[0]);
  row.enabled = "false";
  const normalized = normalizeVendor(row);
  assert.equal(normalized.enabled, false);
  const half = { ...row, enabled: "true", latitude: "34.7", longitude: "" };
  assert.throws(() => normalizeVendor(half), /经纬度/);
});

test("campus validation reports missing centre and bad bounds", () => {
  const empty = validateCampus({
    name: "某校",
    city: "郑州",
    center: null,
    bounds: null,
    regions: ["食堂"],
    categories: [{ name: "面食", emoji: "🍜" }],
    feedbackUrl: null,
    updatedAt: "2026-11-17",
  });
  assert.deepEqual(empty.errors, []);
  assert.equal(empty.warnings.length, 2);

  const bad = validateCampus({
    ...campus,
    bounds: { south: 35, west: 114, north: 34, east: 113 },
  });
  assert.ok(bad.errors.some((error) => error.includes("bounds")));
});

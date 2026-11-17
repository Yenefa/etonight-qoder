// Human-editable CSV → validated data/restaurants.json.
// Usage:
//   node scripts/import-vendors.mjs --export-csv
//   node scripts/import-vendors.mjs --check
//   node scripts/import-vendors.mjs [--input=data/vendors.csv] [--output=data/restaurants.json]
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CSV_COLUMNS,
  normalizeVendor,
  parseCsv,
  toCsv,
  todayIso,
  validateCampus,
  validateVendors,
  vendorToRow,
} from "./lib/vendor-schema.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const args = process.argv.slice(2);
const hasFlag = (name) => args.includes(name);
const option = (name, fallback) => {
  const prefix = `--${name}=`;
  const match = args.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
};

const inputPath = resolve(root, option("input", "data/vendors.csv"));
const outputPath = resolve(root, option("output", "data/restaurants.json"));
const campusPath = resolve(root, option("campus", "data/campus.json"));
const publicDir = resolve(root, "public");
const today = option("today", todayIso());

function printReport(errors, warnings) {
  for (const warning of warnings) console.warn(`警告: ${warning}`);
  for (const error of errors) console.error(`错误: ${error}`);
}

if (hasFlag("--export-csv")) {
  const catalog = JSON.parse(await readFile(outputPath, "utf8"));
  const rows = catalog.map(vendorToRow);
  await writeFile(inputPath, toCsv(rows, CSV_COLUMNS), "utf8");
  console.log(`已从 ${outputPath} 导出 ${rows.length} 条到 ${inputPath}`);
  process.exit(0);
}

const campus = JSON.parse(await readFile(campusPath, "utf8"));
const campusReport = validateCampus(campus);
const rows = parseCsv(await readFile(inputPath, "utf8"));
const vendors = [];
const enabledVendors = [];
const parseErrors = [];
rows.forEach((row, index) => {
  try {
    const { vendor, enabled } = normalizeVendor(row);
    vendors.push(vendor);
    if (enabled) enabledVendors.push(vendor);
  } catch (error) {
    parseErrors.push(`${row.id || `第 ${index + 2} 行`}: ${error.message}`);
  }
});

const report = validateVendors(vendors, { campus, publicDir, today });
const errors = [...campusReport.errors, ...parseErrors, ...report.errors];
const warnings = [...campusReport.warnings, ...report.warnings];
printReport(errors, warnings);

if (errors.length) {
  console.error(`\n导入失败：${errors.length} 个错误，未写入任何文件。`);
  process.exit(1);
}
if (!enabledVendors.length) {
  console.error("导入失败：没有 enabled=true 的商家。");
  process.exit(1);
}
if (hasFlag("--check")) {
  console.log(
    `\n校验通过：${vendors.length} 条记录，其中 ${enabledVendors.length} 条会发布，${warnings.length} 个警告。`,
  );
  process.exit(0);
}

const serialized = `${JSON.stringify(enabledVendors, null, 2)}\n`;
const temporary = `${outputPath}.tmp`;
await mkdir(dirname(outputPath), { recursive: true });
await writeFile(temporary, serialized, "utf8");
await rename(temporary, outputPath);
console.log(
  `\n已写入 ${outputPath}：${enabledVendors.length} 条（输入 ${vendors.length} 条，${warnings.length} 个警告）。`,
);

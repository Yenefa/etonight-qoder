// Validate the catalog, campuses and campaigns, then publish the static copies
// used by the browser, the Python reference server and the Qoder Sites function.
// CATALOG_PATH / CAMPUS_PATH / CAMPUSES_PATH / CAMPAIGNS_PATH can point at fixtures.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateCampus, validateVendors } from "./lib/vendor-schema.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const readJson = async (env, fallback) => {
  try {
    return JSON.parse(
      await readFile(resolve(root, process.env[env] || fallback), "utf8"),
    );
  } catch {
    return null;
  }
};

const catalog = await readJson("CATALOG_PATH", "data/restaurants.json");
const campus = await readJson("CAMPUS_PATH", "data/campus.json");
let campuses = await readJson("CAMPUSES_PATH", "data/campuses.json");
let campaigns = await readJson("CAMPAIGNS_PATH", "data/campaigns.json");

const errors = [];
const warnings = [];

if (!Array.isArray(catalog) || !catalog.length) errors.push("餐饮库不能为空");
if (!campus) errors.push("campus.json 缺失或不是合法 JSON");

const campusReport = campus ? validateCampus(campus) : { errors: [], warnings: [] };
const vendorReport = campus
  ? validateVendors(catalog, { campus, publicDir: resolve(root, "public") })
  : { errors: [], warnings: [] };
errors.push(...campusReport.errors, ...vendorReport.errors);
warnings.push(...campusReport.warnings, ...vendorReport.warnings);

// Backward compatible: a single-campus project without campuses.json becomes one campus.
if (!campuses)
  campuses = [{ ...campus, id: "default", catalogIds: catalog.map((r) => r.id) }];
if (!Array.isArray(campuses) || !campuses.length)
  errors.push("campuses.json 至少需要一个校区");

const catalogIds = new Set(catalog.map((r) => r.id));
const campusIds = new Set();
for (const item of campuses) {
  if (!item || typeof item !== "object") {
    errors.push("campuses.json 存在无效项");
    continue;
  }
  const id = String(item.id ?? "").trim();
  if (!/^[a-z0-9-]{2,32}$/.test(id)) errors.push(`校区 id 无效：${id || "(空)"}`);
  if (campusIds.has(id)) errors.push(`校区 id 重复：${id}`);
  campusIds.add(id);
  const report2 = validateCampus(item);
  errors.push(...report2.errors.map((e) => `[${id}] ${e}`));
  warnings.push(...report2.warnings.map((w) => `[${id}] ${w}`));
  if (!Array.isArray(item.catalogIds)) errors.push(`校区 ${id} 缺少 catalogIds 数组`);
  else
    for (const rid of item.catalogIds)
      if (!catalogIds.has(rid)) errors.push(`校区 ${id} 引用了不存在的餐饮 ${rid}`);
}

if (!campaigns) campaigns = [];
if (!Array.isArray(campaigns)) errors.push("campaigns.json 必须是数组");
else {
  const seen = new Set();
  const linkTypes = new Set(["internal", "external"]);
  for (const c of campaigns) {
    if (!c || typeof c !== "object") {
      errors.push("campaigns.json 存在无效项");
      continue;
    }
    const id = String(c.id ?? "").trim();
    if (!id) errors.push("活动缺少 id");
    if (seen.has(id)) errors.push(`活动 id 重复：${id}`);
    seen.add(id);
    if (!String(c.title ?? "").trim()) errors.push(`活动 ${id} 缺少标题`);
    if (!linkTypes.has(c.linkType))
      errors.push(`活动 ${id} 的 linkType 必须是 internal/external`);
    if (!String(c.linkUrl ?? "").trim()) errors.push(`活动 ${id} 缺少 linkUrl`);
    if (c.campusId != null && !campusIds.has(c.campusId))
      errors.push(`活动 ${id} 指向未知校区 ${c.campusId}`);
    for (const key of ["startsAt", "endsAt"]) {
      if (c[key] != null && Number.isNaN(Date.parse(c[key])))
        errors.push(`活动 ${id} 的 ${key} 不是有效时间`);
    }
    if (c.priority != null && !Number.isInteger(c.priority))
      errors.push(`活动 ${id} 的 priority 必须是整数`);
  }
}

for (const warning of warnings) console.warn(`警告: ${warning}`);
for (const error of errors) console.error(`错误: ${error}`);
if (errors.length) {
  console.error(`\n校验失败：${errors.length} 个错误，未写入任何文件。`);
  process.exit(1);
}

const catalogJson = JSON.stringify(catalog);
const size = Buffer.byteLength(catalogJson);
if (size > 300 * 1024) {
  console.error(`目录 JSON 体积 ${Math.round(size / 1024)}KB 超过 300KB 上限。`);
  process.exit(1);
}
if (process.argv.includes("--check")) {
  console.log(
    `校验通过：${catalog.length} 条餐饮，${campuses.length} 个校区，${campaigns.length} 条活动，${Math.round(size / 1024)}KB。`,
  );
  process.exit(0);
}

await mkdir(resolve(root, "public"), { recursive: true });
await writeFile(resolve(root, "public/catalog.json"), catalogJson);
const defaultCampus = campuses.find((c) => c.id === campus.id) ?? campuses[0];
await writeFile(
  resolve(root, "public/campus.json"),
  JSON.stringify(defaultCampus, null, 2),
);
await writeFile(
  resolve(root, "public/campuses.json"),
  JSON.stringify(campuses, null, 2),
);
await writeFile(
  resolve(root, "public/campaigns.json"),
  JSON.stringify(campaigns, null, 2),
);

// The Sites Function ships the same validated data as modules so the room
// snapshot and the offline static copy can never drift apart.
const functionDir = resolve(root, "sites/functions/app");
await mkdir(functionDir, { recursive: true });
await writeFile(
  resolve(functionDir, "catalog.mjs"),
  `// Generated by scripts/sync-catalog.mjs from data/restaurants.json. Do not edit.\nexport const catalog = ${JSON.stringify(catalog, null, 2)};\n`,
);
await writeFile(
  resolve(functionDir, "campuses.mjs"),
  `// Generated by scripts/sync-catalog.mjs from data/campuses.json. Do not edit.\nexport const campuses = ${JSON.stringify(campuses, null, 2)};\n`,
);
await writeFile(
  resolve(functionDir, "campaigns.mjs"),
  `// Generated by scripts/sync-catalog.mjs from data/campaigns.json. Do not edit.\nexport const campaigns = ${JSON.stringify(campaigns, null, 2)};\n`,
);
console.log(
  `已同步 ${catalog.length} 条餐饮（${Math.round(size / 1024)}KB）；${campuses.length} 个校区；${campaigns.length} 条活动。`,
);

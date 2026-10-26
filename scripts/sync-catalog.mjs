import { readFile, writeFile, mkdir } from "node:fs/promises";
const catalog = JSON.parse(
  await readFile(new URL("../data/restaurants.json", import.meta.url), "utf8"),
);
if (!Array.isArray(catalog) || !catalog.length)
  throw new Error("餐饮库不能为空");
const ids = new Set();
for (const item of catalog) {
  if (!item.id || ids.has(item.id)) throw new Error("餐饮 id 必须唯一且非空");
  ids.add(item.id);
  if (
    !item.name ||
    typeof item.price !== "number" ||
    !Number.isFinite(item.price) ||
    item.price < 0
  )
    throw new Error(`餐饮 ${item.id} 的名称或价格无效`);
  if (
    !item.category ||
    !item.region ||
    typeof item.demo !== "boolean" ||
    !item.verification?.status
  )
    throw new Error(`餐饮 ${item.id} 缺少区域或真实性标记`);
  if (
    item.verification.status === "verified" &&
    (item.demo || !item.verification.source || !item.verification.verifiedAt)
  )
    throw new Error(`餐饮 ${item.id} 缺少核实来源或核实时间`);
}
await mkdir(new URL("../public", import.meta.url), { recursive: true });
await writeFile(
  new URL("../public/catalog.json", import.meta.url),
  JSON.stringify(catalog),
);
console.log(
  `已同步 ${catalog.length} 条餐饮；${catalog.filter((r) => r.demo).length} 条为示例数据。`,
);

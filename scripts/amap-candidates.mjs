// Optional AMap POI candidate finder. It never edits the catalog: it writes a
// review file under data/candidates/ and prints suspected duplicates so a human
// can verify address, hours, coordinates and photos before touching the CSV.
//
//   AMAP_KEY=... node scripts/amap-candidates.mjs --keyword="东门 小吃" --pages=2
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const key = process.env.AMAP_KEY?.trim();
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const prefix = `--${name}=`;
  const match = args.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
};
const keyword = option("keyword", "").trim();
const pages = Math.max(1, Math.min(5, Number(option("pages", "1")) || 1));
if (!key) {
  console.log(
    "未设置 AMAP_KEY，跳过高德候选检索。手工 CSV + 高德取点仍然可用。\n" +
      '示例：AMAP_KEY=你的Key node scripts/amap-candidates.mjs --keyword="东门 小吃"',
  );
  process.exit(0);
}
if (!keyword) {
  console.error("缺少 --keyword，例如 --keyword=东门夜市");
  process.exit(1);
}

const campus = JSON.parse(
  await readFile(resolve(root, "data/campus.json"), "utf8"),
);
const catalog = JSON.parse(
  await readFile(resolve(root, "data/restaurants.json"), "utf8"),
);
const city = option("city", campus.city || "郑州");
const normalize = (value) => String(value ?? "").replace(/\s+/g, "").toLowerCase();
const existing = new Map(
  catalog.map((vendor) => [normalize(vendor.name), vendor.id]),
);

const candidates = [];
for (let page = 1; page <= pages; page += 1) {
  const url = new URL("https://restapi.amap.com/v3/place/text");
  url.search = new URLSearchParams({
    key,
    keywords: keyword,
    city,
    citylimit: "true",
    offset: "25",
    page: String(page),
    extensions: "all",
  }).toString();
  const response = await fetch(url);
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload || payload.status !== "1") {
    console.error(
      `高德请求失败：${payload?.info ?? response.status} ${payload?.infocode ?? ""}`,
    );
    process.exit(1);
  }
  for (const poi of payload.pois ?? []) {
    const [longitude, latitude] = String(poi.location ?? "").split(",").map(Number);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) continue;
    candidates.push({
      poiId: poi.id ?? "",
      name: poi.name ?? "",
      address: poi.address || poi.pname + poi.cityname + poi.adname,
      adcode: poi.adcode ?? "",
      tel: poi.tel || "",
      type: poi.type ?? "",
      longitude,
      latitude,
      coordinateSystem: "GCJ02",
      suspectedDuplicate: existing.get(normalize(poi.name)) ?? null,
    });
  }
}

const stamp = new Date().toISOString().slice(0, 10);
const safeKeyword = keyword.replace(/[^\w\u4e00-\u9fa5-]+/g, "-");
const output = resolve(root, "data/candidates", `amap-${stamp}-${safeKeyword}.json`);
await mkdir(resolve(root, "data/candidates"), { recursive: true });
await writeFile(
  output,
  `${JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      keyword,
      city,
      note: "高德 POI 候选，未核实；请人工确认地址、营业时间、坐标与照片授权后再写入 vendors.csv。",
      candidates,
    },
    null,
    2,
  )}\n`,
  "utf8",
);
console.log(`已写入 ${output}：${candidates.length} 条候选。`);
for (const candidate of candidates.filter((item) => item.suspectedDuplicate)) {
  console.log(
    `疑似重复：${candidate.name} ↔ 已有 ${candidate.suspectedDuplicate}（请人工确认）`,
  );
}

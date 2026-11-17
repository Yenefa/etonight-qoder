// Shared CSV ↔ catalog schema for the real-vendor workflow.
// Imported by scripts/import-vendors.mjs, scripts/sync-catalog.mjs and tests.
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

export const CSV_COLUMNS = [
  "id",
  "name",
  "kind",
  "region",
  "category",
  "price",
  "price_max",
  "currency",
  "description",
  "tags",
  "location_label",
  "address",
  "floor",
  "window",
  "hours",
  "hours_note",
  "location_precision",
  "location_note",
  "latitude",
  "longitude",
  "coord_system",
  "coord_source",
  "accuracy_m",
  "image",
  "photo_credit",
  "image_url",
  "image_kind",
  "image_note",
  "photo_license",
  "photo_taken_at",
  "verification_status",
  "verification_method",
  "verification_source",
  "verified_at",
  "serves_recipes",
  "amap_poi_id",
  "demo",
  "enabled",
];

export const VENDOR_KINDS = ["shop", "stall", "canteen"];
export const LOCATION_PRECISIONS = [
  "storefront",
  "building",
  "gate",
  "landmark",
];
export const COORD_SYSTEMS = ["GCJ02", "WGS84"];
export const COORD_SOURCES = ["amap_poi", "field_gps", "manual_pin"];
export const VERIFICATION_STATUSES = ["demo", "pending", "verified"];
export const VERIFICATION_METHODS = [
  "site_visit",
  "amap_poi",
  "vendor_contact",
];

const ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const RECIPE_ID_RE = /^[a-z0-9][a-z0-9-]{1,79}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

export function todayIso(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export function splitList(value) {
  const text = String(value ?? "").trim();
  if (!text) return [];
  return [
    ...new Set(
      text
        .split(/[|｜]/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

export function parseBoolean(value, fallback = false) {
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return fallback;
  if (["true", "1", "yes", "y", "是"].includes(text)) return true;
  if (["false", "0", "no", "n", "否"].includes(text)) return false;
  throw new Error(`无法识别布尔值「${value}」`);
}

export function parseCsv(text) {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  if (!rows.length) throw new Error("CSV 内容为空");
  const header = rows.shift().map((name) => name.replace(/^\uFEFF/, "").trim());
  if (new Set(header).size !== header.length)
    throw new Error("CSV 表头存在重复列");
  return rows
    .filter((cells) => cells.some((cell) => cell.trim()))
    .map((cells, line) => {
      if (cells.length !== header.length)
        throw new Error(
          `CSV 第 ${line + 2} 行列数与表头不一致（${cells.length} / ${header.length}）`,
        );
      return Object.fromEntries(
        header.map((name, index) => [name, cells[index] ?? ""]),
      );
    });
}

export function toCsv(rows, columns = CSV_COLUMNS) {
  const escape = (value) => {
    const text = value == null ? "" : String(value);
    return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const lines = [
    columns.join(","),
    ...rows.map((row) => columns.map((column) => escape(row[column])).join(",")),
  ];
  // BOM keeps Excel from mangling Chinese headers on Windows.
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

function normalizeTime(value, label) {
  const match = String(value ?? "").trim().match(TIME_RE);
  if (!match) throw new Error(`${label}时间「${value}」不是 HH:MM`);
  return `${match[1].padStart(2, "0")}:${match[2]}`;
}

function parseDays(value) {
  const text = String(value ?? "").trim();
  if (["每天", "每日", "全周", "天天"].includes(text))
    return [0, 1, 2, 3, 4, 5, 6];
  const days = new Set();
  for (const part of text.split(/[,，]/)) {
    const chunk = part.trim();
    if (!chunk) throw new Error(`营业日「${text}」为空`);
    const range = chunk.match(/^(\d)\s*[-~—]\s*(\d)$/);
    if (range) {
      let start = Number(range[1]);
      let end = Number(range[2]);
      if (start > end) [start, end] = [end, start];
      for (let day = start; day <= end; day += 1) days.add(day);
    } else if (/^\d$/.test(chunk)) {
      days.add(Number(chunk));
    } else {
      throw new Error(`无法识别营业日「${chunk}」`);
    }
  }
  for (const day of days) {
    if (day < 0 || day > 6) throw new Error(`营业日 ${day} 超出 0–6`);
  }
  return [...days].sort();
}

/** `1-5 10:30-13:30; 1-5 17:00-20:30` or `每天 10:00-22:00`. */
export function parseHours(value) {
  const text = String(value ?? "").trim();
  if (!text) return [];
  return text
    .split(/[;；]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const match = part.match(/^(.+?)\s+(\S+)\s*[-~—]\s*(\S+)$/);
      if (!match)
        throw new Error(
          `营业时间「${part}」格式应为「1-5 10:30-13:30」或「每天 10:00-22:00」`,
        );
      const days = parseDays(match[1]);
      const open = normalizeTime(match[2], "开始");
      const close = normalizeTime(match[3], "结束");
      if (open === close) throw new Error(`营业时间「${part}」开始与结束相同`);
      return { days, open, close };
    });
}

export function formatHours(windows) {
  if (!Array.isArray(windows) || !windows.length) return "";
  return windows
    .map((window) => {
      const days =
        window.days?.length === 7
          ? "每天"
          : (window.days ?? []).join("，");
      return `${days} ${window.open}-${window.close}`;
    })
    .join("; ");
}

function nullable(value) {
  const text = String(value ?? "").trim();
  return text ? text : null;
}

function numberOrNull(value, label) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const number = Number(text);
  if (!Number.isFinite(number)) throw new Error(`${label}「${value}」不是数字`);
  return number;
}

function integerOrNull(value, label) {
  const number = numberOrNull(value, label);
  if (number !== null && !Number.isInteger(number))
    throw new Error(`${label}「${value}」必须是整数`);
  return number;
}

/**
 * Turn one CSV row into a catalog record. Returns `{ vendor, enabled }` so the
 * importer can keep disabled records in the spreadsheet without shipping them.
 */
export function normalizeVendor(row) {
  const demo = parseBoolean(row.demo, false);
  const enabled = parseBoolean(row.enabled, true);
  const latitude = numberOrNull(row.latitude, "纬度");
  const longitude = numberOrNull(row.longitude, "经度");
  if ((latitude === null) !== (longitude === null))
    throw new Error("经纬度必须同时填写或同时留空");
  const kind = (row.kind || "").trim();
  if (!VENDOR_KINDS.includes(kind))
    throw new Error(`商家类型「${row.kind}」无效`);
  const locationPrecision =
    nullable(row.location_precision) ??
    (kind === "stall" ? "gate" : kind === "canteen" ? "building" : "storefront");
  const coordinates =
    latitude === null
      ? null
      : {
          latitude,
          longitude,
          system: (row.coord_system || "GCJ02").trim().toUpperCase(),
          source: nullable(row.coord_source) ?? undefined,
          accuracyMeters: numberOrNull(row.accuracy_m, "坐标精度"),
        };
  const verificationStatus = (row.verification_status || (demo ? "demo" : "pending")).trim();
  const imageKind =
    nullable(row.image_kind) ??
    (demo ? "illustrative-food-photo" : "on-site-photo");
  const vendor = {
    id: String(row.id ?? "").trim(),
    name: String(row.name ?? "").trim(),
    kind,
    category: String(row.category ?? "").trim(),
    region: String(row.region ?? "").trim(),
    price: integerOrNull(row.price, "价格"),
    priceMax: integerOrNull(row.price_max, "价格上限"),
    currency: (row.currency || "CNY").trim(),
    image: String(row.image ?? "").trim(),
    description: String(row.description ?? "").trim(),
    tags: splitList(row.tags),
    demo,
    locationLabel: String(row.location_label ?? "").trim(),
    address: nullable(row.address),
    floor: nullable(row.floor),
    window: nullable(row.window),
    distanceMeters: null,
    coordinates,
    hours: parseHours(row.hours),
    hoursNote: nullable(row.hours_note),
    locationPrecision,
    locationNote: nullable(row.location_note),
    servesRecipeIds: splitList(row.serves_recipes),
    verification: {
      status: verificationStatus,
      source: nullable(row.verification_source),
      verifiedAt: nullable(row.verified_at),
      ...(nullable(row.verification_method)
        ? { method: row.verification_method.trim() }
        : {}),
    },
    imageSource: {
      provider: String(row.photo_credit || (demo ? "示例图库" : "店内实拍")).trim(),
      url: String(row.image_url || "").trim(),
      kind: imageKind,
      note: String(row.image_note || "").trim(),
      license: nullable(row.photo_license),
      takenAt: nullable(row.photo_taken_at),
    },
  };
  if (nullable(row.amap_poi_id)) vendor.amapPoiId = row.amap_poi_id.trim();
  return { vendor, enabled };
}

export function vendorToRow(vendor) {
  const coordinates = vendor.coordinates;
  return {
    id: vendor.id ?? "",
    name: vendor.name ?? "",
    kind:
      vendor.kind ??
      (String(vendor.region ?? "").includes("食堂") ? "canteen" : "shop"),
    region: vendor.region ?? "",
    category: vendor.category ?? "",
    price: vendor.price ?? "",
    price_max: vendor.priceMax ?? "",
    currency: vendor.currency ?? "CNY",
    description: vendor.description ?? "",
    tags: (vendor.tags ?? []).join("|"),
    location_label: vendor.locationLabel ?? "",
    address: vendor.address ?? "",
    floor: vendor.floor ?? "",
    window: vendor.window ?? "",
    hours: formatHours(vendor.hours),
    hours_note: vendor.hoursNote ?? "",
    location_precision: vendor.locationPrecision ?? "",
    location_note: vendor.locationNote ?? "",
    latitude: coordinates?.latitude ?? "",
    longitude: coordinates?.longitude ?? "",
    coord_system: coordinates?.system ?? "",
    coord_source: coordinates?.source ?? "",
    accuracy_m: coordinates?.accuracyMeters ?? "",
    image: vendor.image ?? "",
    photo_credit: vendor.imageSource?.provider ?? "",
    image_url: vendor.imageSource?.url ?? "",
    image_kind: vendor.imageSource?.kind ?? "",
    image_note: vendor.imageSource?.note ?? "",
    photo_license: vendor.imageSource?.license ?? "",
    photo_taken_at: vendor.imageSource?.takenAt ?? "",
    verification_status: vendor.verification?.status ?? "",
    verification_method: vendor.verification?.method ?? "",
    verification_source: vendor.verification?.source ?? "",
    verified_at: vendor.verification?.verifiedAt ?? "",
    serves_recipes: (vendor.servesRecipeIds ?? []).join("|"),
    amap_poi_id: vendor.amapPoiId ?? "",
    demo: String(Boolean(vendor.demo)),
    enabled: "true",
  };
}

export function validateCampus(campus) {
  const errors = [];
  const warnings = [];
  if (!campus || typeof campus !== "object")
    return { errors: ["campus.json 不是对象"], warnings };
  if (!String(campus.name ?? "").trim()) errors.push("campus.name 不能为空");
  if (!String(campus.city ?? "").trim()) errors.push("campus.city 不能为空");
  const regions = Array.isArray(campus.regions) ? campus.regions : [];
  if (!regions.length) errors.push("campus.regions 至少需要一个区域");
  if (new Set(regions).size !== regions.length)
    errors.push("campus.regions 存在重复区域");
  const categories = Array.isArray(campus.categories) ? campus.categories : [];
  if (!categories.length) errors.push("campus.categories 至少需要一个类型");
  const names = new Set();
  for (const category of categories) {
    if (!category || typeof category !== "object")
      errors.push("campus.categories 存在无效项");
    else {
      if (!String(category.name ?? "").trim())
        errors.push("campus.categories 存在空名称");
      if (!String(category.emoji ?? "").trim())
        errors.push(`类型「${category.name ?? "?"}」缺少 emoji`);
      if (names.has(category.name))
        errors.push(`campus.categories 重复类型「${category.name}」`);
      names.add(category.name);
    }
  }
  const validPoint = (point, label) => {
    if (
      !point ||
      typeof point !== "object" ||
      !Number.isFinite(point.latitude) ||
      !Number.isFinite(point.longitude)
    ) {
      errors.push(`${label} 必须包含有效经纬度`);
      return false;
    }
    if (point.system !== "GCJ02")
      errors.push(`${label}.system 必须是 GCJ02`);
    if (
      point.latitude < 3 ||
      point.latitude > 54 ||
      point.longitude < 73 ||
      point.longitude > 136
    )
      errors.push(`${label} 超出中国范围，请检查经纬度`);
    return true;
  };
  if (campus.center == null) {
    warnings.push("campus.center 未填写：距离展示会隐藏");
  } else {
    validPoint(campus.center, "campus.center");
  }
  if (campus.bounds == null) {
    warnings.push("campus.bounds 未填写：导入时无法校验坐标是否在校区内");
  } else {
    const { south, west, north, east } = campus.bounds;
    if (![south, west, north, east].every(Number.isFinite))
      errors.push("campus.bounds 必须包含 south/west/north/east 数字");
    else if (south >= north || west >= east)
      errors.push("campus.bounds 的 south<north 且 west<east 必须成立");
  }
  if (campus.feedbackUrl != null) {
    try {
      const url = new URL(campus.feedbackUrl);
      if (!["http:", "https:"].includes(url.protocol))
        errors.push("campus.feedbackUrl 只支持 http(s)");
    } catch {
      errors.push("campus.feedbackUrl 不是有效 URL");
    }
  }
  if (campus.updatedAt != null && !DATE_RE.test(String(campus.updatedAt)))
    errors.push("campus.updatedAt 必须是 YYYY-MM-DD");
  return { errors, warnings };
}

export function validateVendors(
  vendors,
  { campus = null, publicDir = null, today = todayIso() } = {},
) {
  const errors = [];
  const warnings = [];
  const ids = new Set();
  let demoCount = 0;
  if (!Array.isArray(vendors) || !vendors.length) {
    errors.push("餐饮库不能为空");
    return { errors, warnings };
  }
  if (campus) {
    const campusReport = validateCampus(campus);
    errors.push(...campusReport.errors);
    warnings.push(...campusReport.warnings);
  } else {
    errors.push("缺少 campus.json，无法校验区域与类型");
  }
  const regions = new Set(campus?.regions ?? []);
  const categories = new Set(
    (campus?.categories ?? []).map((item) => item.name),
  );
  const bounds = campus?.bounds ?? null;
  for (const vendor of vendors) {
    const label = vendor.id || "(缺少 id)";
    const fail = (message) => errors.push(`${label}: ${message}`);
    const warn = (message) => warnings.push(`${label}: ${message}`);
    if (!ID_RE.test(vendor.id ?? ""))
      fail("id 必须是 2–64 位小写字母、数字或连字符");
    if (ids.has(vendor.id)) fail("id 重复");
    ids.add(vendor.id);
    if (!vendor.name) fail("name 不能为空");
    if (!vendor.description) fail("description 不能为空");
    if (!VENDOR_KINDS.includes(vendor.kind))
      fail(`kind「${vendor.kind}」无效`);
    if (!regions.has(vendor.region))
      fail(`region「${vendor.region}」不在 campus.regions 中`);
    if (!categories.has(vendor.category))
      fail(`category「${vendor.category}」不在 campus.categories 中`);
    if (!Number.isInteger(vendor.price) || vendor.price < 0)
      fail("price 必须是大于等于 0 的整数");
    if (
      vendor.priceMax != null &&
      (!Number.isInteger(vendor.priceMax) ||
        vendor.priceMax < vendor.price)
    )
      fail("priceMax 必须是不小于 price 的整数");
    if (!VERIFICATION_STATUSES.includes(vendor.verification?.status))
      fail(`verification.status「${vendor.verification?.status}」无效`);
    if (vendor.demo) demoCount += 1;
    if (vendor.demo && vendor.verification?.status !== "demo")
      fail("demo=true 的记录必须标记 verification.status=demo");
    if (!vendor.demo && vendor.verification?.status === "demo")
      fail("非 demo 记录不能使用 verification.status=demo");
    if (vendor.verification?.status === "verified") {
      if (vendor.demo) fail("verified 记录不能是 demo");
      if (!vendor.verification.source) fail("verified 记录缺少核实来源");
      if (!vendor.verification.method) fail("verified 记录缺少核实方式");
      const verifiedAt = vendor.verification.verifiedAt;
      if (!verifiedAt) fail("verified 记录缺少核实日期");
      else if (!DATE_RE.test(verifiedAt))
        fail("verifiedAt 必须是 YYYY-MM-DD");
      else if (verifiedAt > today)
        fail(`verifiedAt ${verifiedAt} 晚于今天`);
      if (
        vendor.verification.method &&
        !VERIFICATION_METHODS.includes(vendor.verification.method)
      )
        fail(`verification.method「${vendor.verification.method}」无效`);
    }
    if (vendor.kind === "stall") {
      if (!["gate", "landmark"].includes(vendor.locationPrecision))
        fail("摊位 locationPrecision 只能是 gate 或 landmark");
      if (!vendor.locationNote)
        fail("摊位必须填写 locationNote（位置以现场为准）");
    }
    if (vendor.kind === "canteen") {
      if (!vendor.floor && !vendor.window && !vendor.locationLabel)
        fail("食堂档口必须填写楼层、窗口或位置说明");
    }
    if (!LOCATION_PRECISIONS.includes(vendor.locationPrecision))
      fail(`locationPrecision「${vendor.locationPrecision}」无效`);
    const coordinates = vendor.coordinates;
    if (coordinates) {
      if (!COORD_SYSTEMS.includes(coordinates.system))
        fail("coord_system 必须是 GCJ02 或 WGS84");
      if (
        !Number.isFinite(coordinates.latitude) ||
        !Number.isFinite(coordinates.longitude) ||
        Math.abs(coordinates.latitude) > 90 ||
        Math.abs(coordinates.longitude) > 180
      )
        fail("经纬度超出有效范围");
      if (!COORD_SOURCES.includes(coordinates.source))
        fail("有坐标时必须填写 coord_source");
      if (
        coordinates.accuracyMeters == null ||
        !Number.isFinite(coordinates.accuracyMeters) ||
        coordinates.accuracyMeters < 0
      )
        fail("有坐标时必须填写 accuracy_m");
      if (coordinates.system === "WGS84")
        warn("WGS84 坐标不会直接用于高德导航，请转换为 GCJ02");
      if (bounds && coordinates.system === "GCJ02") {
        const { south, west, north, east } = bounds;
        if (
          coordinates.latitude < south ||
          coordinates.latitude > north ||
          coordinates.longitude < west ||
          coordinates.longitude > east
        )
          warn("坐标落在 campus.bounds 之外，请确认");
      }
    } else {
      if (vendor.kind === "shop")
        warn("门店没有坐标，只能按地址搜索");
      if (vendor.kind === "stall")
        warn("摊位没有坐标，只能搜索地标");
    }
    if (!vendor.image?.startsWith("/"))
      fail("image 必须是以 / 开头的 public 路径");
    else if (publicDir) {
      const file = join(publicDir, vendor.image.replace(/^\//, ""));
      if (!existsSync(file)) fail(`图片不存在：${vendor.image}`);
      else {
        const size = statSync(file).size;
        if (size > 500 * 1024)
          warn(`图片 ${vendor.image} 超过 500KB（${Math.round(size / 1024)}KB）`);
      }
    }
    if (!vendor.demo) {
      if (!vendor.imageSource?.provider)
        fail("非 demo 记录缺少 photo_credit");
      if (!vendor.imageSource?.license)
        fail("非 demo 记录缺少 photo_license");
      if (!vendor.imageSource?.takenAt)
        fail("非 demo 记录缺少 photo_taken_at");
      else if (!DATE_RE.test(vendor.imageSource.takenAt))
        fail("photo_taken_at 必须是 YYYY-MM-DD");
      if (
        vendor.imageSource?.kind &&
        !["on-site-photo", "illustrative-food-photo"].includes(
          vendor.imageSource.kind,
        )
      )
        fail(`image_kind「${vendor.imageSource.kind}」无效`);
    }
    if (!Array.isArray(vendor.hours) || !vendor.hours.length)
      warn("未填写营业时间，页面会显示「待核实」");
    else {
      for (const window of vendor.hours) {
        if (
          !Array.isArray(window.days) ||
          !window.days.length ||
          window.days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)
        )
          fail("营业日必须是 0–6");
        if (!TIME_RE.test(window.open) || !TIME_RE.test(window.close))
          fail("营业时间必须是 HH:MM");
      }
    }
    for (const recipeId of vendor.servesRecipeIds ?? []) {
      if (!RECIPE_ID_RE.test(recipeId))
        fail(`serves_recipes「${recipeId}」不是有效菜谱 id`);
    }
  }
  if (demoCount)
    warnings.push(`目录含 ${demoCount} 条 demo 记录，正式发布前请替换为真实商家`);
  return { errors, warnings };
}

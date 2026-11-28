import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

function parseCsv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"' && cell === "") {
      quoted = true;
    } else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (char !== "\r") {
      cell += char;
    }
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function baseline(price: number | null, priceMax: number | null, hours: string) {
  return createHash("sha256").update(JSON.stringify([
    price === null ? "" : String(price),
    priceMax === null ? "" : String(priceMax),
    hours,
  ])).digest("hex");
}

async function openVendorWorkbench(page: Page) {
  await page.goto("/admin.html");
  await page.getByLabel("管理员口令").fill("test-admin");
  await page.getByRole("button", { name: "进入后台" }).click();
  await expect(page.locator("#dashboard")).toBeVisible();
  await page.getByRole("button", { name: "商家数据", exact: true }).click();
  await expect(page.locator("#v-table [data-vedit]").first()).toBeVisible();
}

async function tableVendorIds(page: Page) {
  return page.locator("#v-table [data-vedit]").evaluateAll((buttons) =>
    buttons.map((button) => button.getAttribute("data-vedit")),
  );
}

async function exportCsv(page: Page) {
  const button = page.getByRole("button", { name: "导出当前清单" });
  await expect(button).toBeVisible();
  const downloadPromise = page.waitForEvent("download");
  await button.click();
  const download = await downloadPromise;
  const path = await download.path();
  expect(path).not.toBeNull();
  return {
    filename: download.suggestedFilename(),
    text: (await readFile(path!, "utf8")).replace(/^\uFEFF/, ""),
  };
}

test("exports exactly the visible real vendors missing prices", async ({ page }) => {
  test.skip(process.env.E2E_BACKEND === "sites", "merchant workbench is the local Python reference only");
  await openVendorWorkbench(page);
  await page.getByRole("button", { name: /缺价格/ }).click();
  const visibleIds = await tableVendorIds(page);
  expect(visibleIds.length).toBeGreaterThan(0);

  const { filename, text } = await exportCsv(page);
  const rows = parseCsv(text);

  expect(filename).toMatch(/^vendors-missing-price-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(rows[0]).toEqual([
    "商家ID", "校区", "名称", "区域", "分类", "价格", "价格上限",
    "营业时间", "纬度", "经度", "核实状态", "待补字段", "补数基线",
  ]);
  expect(rows.slice(1).map((row) => row[0])).toEqual(visibleIds);
  expect(rows.slice(1).every((row) => /^[a-f0-9]{64}$/.test(row[12]))).toBe(true);
  expect(visibleIds).toContain("west-02");
  expect(visibleIds).toContain("west-15");
  expect(visibleIds).not.toContain("west-05");
  expect(visibleIds).not.toContain("stall-06");
  expect(rows.slice(1).every((row) => row[11].includes("价格"))).toBe(true);
});

test("exports exactly the rows after health, campus, and search filters combine", async ({ page }) => {
  test.skip(process.env.E2E_BACKEND === "sites", "merchant workbench is the local Python reference only");
  await openVendorWorkbench(page);
  await page.getByRole("button", { name: /示例数据/ }).click();
  await page.getByLabel("校区筛选").selectOption("hncj");
  await page.getByLabel("搜索（名称 / id / 区域）").fill("demo-00");
  const visibleIds = await tableVendorIds(page);
  expect(visibleIds.length).toBeGreaterThan(0);

  const { text } = await exportCsv(page);
  const rows = parseCsv(text);

  expect(rows.slice(1).map((row) => row[0])).toEqual(visibleIds);
  expect(rows.slice(1).every((row) => row[1].includes("河南财经政法大学"))).toBe(true);
  expect(rows.slice(1).every((row) => row[11] === "示例")).toBe(true);
});

test("escapes spreadsheet formulas and preserves delimiters and unknown fields", async ({ page }) => {
  test.skip(process.env.E2E_BACKEND === "sites", "merchant workbench is the local Python reference only");
  await page.route("**/api/admin/vendors", (route) => route.fulfill({
    json: {
      vendors: [{
        id: "=1+1",
        campusIds: ["zzist"],
        name: '=HYPERLINK("https://example.com","x")',
        kind: "shop",
        region: "区域,一",
        category: '分类"二',
        price: 0,
        price_max: null,
        backfill_baseline: baseline(0, null, ""),
        hours: "",
        latitude: "",
        longitude: "",
        verification_status: "pending",
        demo: "false",
        enabled: "true",
        image: "",
        description: "",
        location_label: "",
        address: "",
        floor: "",
        window: "",
        location_precision: "storefront",
        location_note: "",
        hours_note: "",
        coord_source: "",
        accuracy_m: "",
        photo_credit: "",
        photo_license: "",
        photo_taken_at: "",
        verify_method: "",
        verify_source: "",
        verified_at: "",
        tags: "",
      }],
      campuses: [{
        id: "zzist",
        name: "郑州科技学院",
        regions: ["区域,一"],
        categories: [{ name: '分类"二' }],
      }],
      counts: { total: 1, enabled: 1, stall: 0, demo: 0 },
    },
  }));
  await openVendorWorkbench(page);
  await page.getByRole("button", { name: /缺价格/ }).click();

  const { text } = await exportCsv(page);
  const rows = parseCsv(text);

  expect(rows).toHaveLength(2);
  expect(rows[1]).toEqual([
    "'=1+1",
    "郑州科技学院",
    "'=HYPERLINK(\"https://example.com\",\"x\")",
    "区域,一",
    '分类"二',
    "",
    "",
    "",
    "",
    "",
    "pending",
    "价格|时间|坐标|待核实",
    baseline(0, null, ""),
  ]);
});

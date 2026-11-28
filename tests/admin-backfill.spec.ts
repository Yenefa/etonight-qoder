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
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === "") quoted = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (char !== "\r") cell += char;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows.filter((items) => items.some((item) => item !== ""));
}

function csvCell(value: string) {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function toCsv(rows: string[][]) {
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

async function openWorkbench(page: Page) {
  await page.goto("/admin.html");
  await page.getByLabel("管理员口令").fill("test-admin");
  await page.getByRole("button", { name: "进入后台" }).click();
  await page.getByRole("button", { name: "商家数据", exact: true }).click();
  await expect(page.locator("#v-table [data-vedit]").first()).toBeVisible();
}

async function correctedCsv(page: Page) {
  await page.getByRole("button", { name: /缺价格/ }).click();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出当前清单" }).click();
  const download = await downloadPromise;
  const text = (await readFile((await download.path())!, "utf8")).replace(/^\uFEFF/, "");
  const rows = parseCsv(text);
  const headers = rows[0];
  const row = rows.find((items) => items[0] === "west-02")!;
  expect(row).toBeDefined();
  expect(row[headers.indexOf("补数基线")]).toMatch(/^[a-f0-9]{64}$/);
  row[headers.indexOf("价格")] = "18";
  row[headers.indexOf("营业时间")] = "每天 10:00-22:00";
  return { csv: toCsv(rows), baseline: row[headers.indexOf("补数基线")] };
}

async function chooseCsv(page: Page, csv: string, name = "补数清单.csv") {
  const button = page.getByRole("button", { name: "导入补数 CSV" });
  await expect(button).toBeVisible();
  await page.locator("#v-backfill-file").setInputFiles({
    name,
    mimeType: "text/csv",
    buffer: Buffer.from(csv, "utf8"),
  });
}

function checklistCsv(baseline: string, rows: string[][] = [["west-02", baseline, "18", "", "每天 10:00-22:00"]]) {
  return toCsv([["商家ID", "补数基线", "价格", "价格上限", "营业时间"], ...rows]);
}

test("previews server-validated changes and applies only nonblank patch fields", async ({ page }) => {
  test.skip(process.env.E2E_BACKEND === "sites", "merchant workbench is the local Python reference only");
  await openWorkbench(page);
  const { csv, baseline } = await correctedCsv(page);
  let applied: any;
  let applies = 0;
  await page.route("**/api/admin/vendors/backfill", async (route) => {
    const body = route.request().postDataJSON();
    if (body.preview) return route.continue();
    applied = body;
    applies += 1;
    return route.fulfill({ json: { ok: true, preview: false, count: 1, summary: "已写入 1 条" } });
  });

  await chooseCsv(page, csv);
  await expect(page.locator("#v-backfill-card")).toBeVisible();
  await expect(page.locator("#v-backfill-preview")).toContainText("west-02");
  await expect(page.locator("#v-backfill-preview")).toContainText("18");
  await expect(page.locator("#v-backfill-preview")).toContainText("每天 10:00-22:00");
  await page.getByRole("button", { name: "确认应用", exact: true }).click();

  await expect(page.locator("#v-notice")).toContainText("已批量补数 1 家");
  expect(applied.preview).toBe(false);
  expect(applied.rows.filter((row: any) => Object.keys(row.patch).length)).toEqual([{
    id: "west-02",
    baseline,
    patch: { price: "18", hours: "每天 10:00-22:00" },
  }]);
  expect(applied.rows.every((row: any) => row.id && /^[a-f0-9]{64}$/.test(row.baseline))).toBe(true);
  await expect(page.locator("#v-backfill-card")).toBeHidden();

  await chooseCsv(page, csv, "第二批.csv");
  await expect(page.locator("#v-backfill-card")).toBeVisible();
  await expect(page.getByRole("button", { name: "确认应用", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "确认应用", exact: true }).click();
  await expect(page.locator("#v-backfill-card")).toBeHidden();
  expect(applies).toBe(2);
});

test("shows a stale-export rejection without claiming success", async ({ page }) => {
  test.skip(process.env.E2E_BACKEND === "sites", "merchant workbench is the local Python reference only");
  await openWorkbench(page);
  const { csv } = await correctedCsv(page);
  await page.route("**/api/admin/vendors/backfill", async (route) => {
    if (route.request().postDataJSON().preview) return route.continue();
    return route.fulfill({ status: 400, json: { error: "商家 west-02 的价格或营业时间已变化，请重新导出清单" } });
  });

  await chooseCsv(page, csv);
  await expect(page.getByRole("button", { name: "确认应用", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "确认应用", exact: true }).click();
  await expect(page.locator("#v-backfill-notice")).toContainText("已变化");
  await expect(page.locator("#v-notice")).not.toContainText("已批量补数");
  await expect(page.getByRole("button", { name: "确认应用", exact: true })).toBeEnabled();
});

test("keeps merchant write controls hidden on Sites", async ({ page }) => {
  test.skip(process.env.E2E_BACKEND !== "sites", "Sites build must not expose the local workbench");
  await page.route("http://test.qoder.website/admin.html", async (route) => route.fulfill({
    contentType: "text/html",
    body: await readFile("dist/admin.html", "utf8"),
  }));
  await page.route("http://test.qoder.website/community.css", async (route) => route.fulfill({
    contentType: "text/css",
    body: await readFile("dist/community.css", "utf8"),
  }));
  await page.route("http://test.qoder.website/admin.js", async (route) => route.fulfill({
    contentType: "text/javascript",
    body: await readFile("dist/admin.js", "utf8"),
  }));
  await page.route("**/functions/v1/app/api/admin/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const payload = path.endsWith("/me") || path.endsWith("/login") ? { ok: true, token: "test-admin" }
      : path.endsWith("/submissions") ? { submissions: [] }
        : path.endsWith("/campaigns") ? { campaigns: [] }
          : path.endsWith("/audit") ? { entries: [] } : { ok: true };
    return route.fulfill({ json: payload });
  });
  await page.goto("http://test.qoder.website/admin.html");
  await page.getByRole("button", { name: "商家数据", exact: true }).click();
  await expect(page.locator("#v-import")).toHaveClass(/hidden/);
  await expect(page.locator("#v-import")).toBeHidden();
  await expect(page.locator("#v-new")).toBeHidden();
  await expect(page.locator("#v-export")).toBeHidden();
  await expect(page.locator("#v-notice")).toContainText("只在本机 Python 服务中可用");
});

test("rejects a checklist without required columns before preview", async ({ page }) => {
  test.skip(process.env.E2E_BACKEND === "sites", "merchant workbench is the local Python reference only");
  await openWorkbench(page);
  let requests = 0;
  await page.route("**/api/admin/vendors/backfill", (route) => {
    requests += 1;
    return route.continue();
  });
  await chooseCsv(page, toCsv([["商家ID", "价格"], ["west-02", "18"]]));
  await expect(page.locator("#v-backfill-notice")).toContainText("缺少必要列");
  await expect(page.getByRole("button", { name: "确认应用", exact: true })).toBeHidden();
  expect(requests).toBe(0);
});

test("does not silently drop unknown ids whose patch fields are blank", async ({ page }) => {
  test.skip(process.env.E2E_BACKEND === "sites", "merchant workbench is the local Python reference only");
  await openWorkbench(page);
  const { baseline } = await correctedCsv(page);
  let sentRows: any[] = [];
  await page.route("**/api/admin/vendors/backfill", async (route) => {
    sentRows = route.request().postDataJSON().rows;
    if (sentRows.some((row) => row.id === "missing-vendor")) {
      return route.fulfill({ status: 400, json: { error: "商家 missing-vendor 不存在" } });
    }
    return route.fulfill({ json: { ok: true, preview: true, count: 1, changes: [] } });
  });
  await chooseCsv(page, checklistCsv(baseline, [
    ["west-02", baseline, "18", "", ""],
    ["missing-vendor", baseline, "", "", ""],
  ]));
  await expect(page.locator("#v-backfill-notice")).toContainText("不存在");
  expect(sentRows).toHaveLength(2);
  await expect(page.getByRole("button", { name: "确认应用", exact: true })).toBeHidden();
});

test("rejects malformed unquoted quotes before sending a preview", async ({ page }) => {
  test.skip(process.env.E2E_BACKEND === "sites", "merchant workbench is the local Python reference only");
  await openWorkbench(page);
  const { baseline } = await correctedCsv(page);
  let requests = 0;
  await page.route("**/api/admin/vendors/backfill", (route) => {
    requests += 1;
    return route.continue();
  });
  await chooseCsv(page, checklistCsv(baseline).replace(",18,", ',1"8,'));
  await expect(page.locator("#v-backfill-notice")).toContainText("引号格式");
  expect(requests).toBe(0);
});

test("a slower old preview cannot overwrite the newest checklist", async ({ page }) => {
  test.skip(process.env.E2E_BACKEND === "sites", "merchant workbench is the local Python reference only");
  await openWorkbench(page);
  const { baseline } = await correctedCsv(page);
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  let requests = 0;
  await page.route("**/api/admin/vendors/backfill", async (route) => {
    requests += 1;
    if (requests === 1) {
      await blocked;
      return route.fulfill({ json: { ok: true, preview: true, count: 1, changes: [{ id: "west-03", name: "旧清单", fields: [{ field: "price", label: "价格", before: "", after: "18" }] }] } });
    }
    return route.fulfill({ json: { ok: true, preview: true, count: 1, changes: [{ id: "west-02", name: "新清单", fields: [{ field: "price", label: "价格", before: "", after: "18" }] }] } });
  });
  await chooseCsv(page, checklistCsv(baseline), "旧清单.csv");
  await expect.poll(() => requests).toBe(1);
  await chooseCsv(page, checklistCsv(baseline), "新清单.csv");
  await expect(page.locator("#v-backfill-summary")).toContainText("新清单.csv");
  release();
  await expect(page.locator("#v-backfill-preview")).toContainText("新清单");
  await expect(page.locator("#v-backfill-summary")).toContainText("新清单.csv");
});

test("committed apply survives refresh failure and surfaces audit warnings", async ({ page }) => {
  test.skip(process.env.E2E_BACKEND === "sites", "merchant workbench is the local Python reference only");
  await openWorkbench(page);
  const { csv } = await correctedCsv(page);
  let applied = false;
  await page.route("**/api/admin/vendors/backfill", async (route) => {
    if (route.request().postDataJSON().preview) return route.continue();
    applied = true;
    return route.fulfill({ json: { ok: true, preview: false, count: 1, summary: "已写入 1 条", auditError: "数据已保存，但审计记录写入失败", reloadError: "数据已保存，但运行目录刷新失败" } });
  });
  await page.route("**/api/admin/vendors", (route) => applied
    ? route.fulfill({ status: 500, json: { error: "刷新失败" } })
    : route.continue());
  await chooseCsv(page, csv);
  await page.getByRole("button", { name: "确认应用", exact: true }).click();
  await expect(page.locator("#v-notice")).toContainText("已批量补数 1 家");
  await expect(page.locator("#v-notice")).toContainText("刷新失败");
  await expect(page.locator("#v-notice")).toContainText("审计记录写入失败");
  await expect(page.locator("#v-notice")).toContainText("运行目录刷新失败");
  await expect(page.locator("#v-backfill-card")).toBeHidden();
  await expect(page.locator("#v-backfill-notice")).not.toContainText("刷新失败");
});

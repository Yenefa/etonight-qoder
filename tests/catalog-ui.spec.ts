import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const read = <T>(path: string): T =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const pilot = read<unknown[]>("./fixtures/catalog.pilot.json");
const campus = read<Record<string, unknown>>("./fixtures/campus.pilot.json");

async function openPilot(page: Page) {
  await page.route("**/catalog.json", (route) =>
    route.fulfill({ json: pilot }),
  );
  await page.route("**/api/restaurants", (route) =>
    route.fulfill({ json: { restaurants: pilot } }),
  );
  await page.route("**/campus.json", (route) =>
    route.fulfill({ json: campus }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "美食图鉴", exact: true }).click();
}

async function openDetail(page: Page, name: string) {
  await page.getByRole("button", { name: new RegExp(name) }).first().click();
  return page.getByRole("dialog");
}

test("verified catalog shows kind, hours, distance, price range and credits", async ({
  page,
}) => {
  await openPilot(page);
  await expect(page.locator(".food-tile")).toHaveCount(4);
  const first = page.locator(".food-tile").first();
  await expect(first.locator(".kind-badge")).toHaveText("门店");
  await expect(first).toContainText("¥15–22");
  await expect(first.locator(".distance-text")).toContainText("距校区中心");
  await expect(first.locator(".open-badge")).toBeVisible();

  const dialog = await openDetail(page, "东门小馆");
  await expect(dialog).toContainText("门店");
  await expect(dialog).toContainText("营业时间");
  await expect(dialog).toContainText("每天 10:00–22:00");
  await expect(dialog).toContainText("2026-11-17 核实");
  await expect(dialog).toContainText("店内实拍");
  await expect(dialog).toContainText("信息有误？告诉我们");
  const nav = dialog.getByRole("link", { name: "步行导航到店" });
  await expect(nav).toHaveAttribute("href", /uri\.amap\.com\/navigation/);
  await expect(nav).toHaveAttribute("href", /mode=walk/);
});

test("stalls navigate to the gate with an on-site warning", async ({
  page,
}) => {
  await openPilot(page);
  const dialog = await openDetail(page, "老张烤冷面");
  await expect(dialog).toContainText("校门摊位");
  await expect(dialog.getByText("每天 10:00–22:00")).toHaveCount(0);
  await expect(dialog).toContainText("17:00–23:30");
  await expect(dialog).toContainText("位置以现场为准");
  const nav = dialog.getByRole("link", { name: /导航到东门夜市入口/ });
  await expect(nav).toHaveAttribute("href", /uri\.amap\.com\/navigation/);
});

test("canteen windows describe the floor and never fake a pin", async ({
  page,
}) => {
  await openPilot(page);
  const dialog = await openDetail(page, "一楼麻辣香锅");
  await expect(dialog).toContainText("食堂档口");
  await expect(dialog).toContainText("1F");
  await expect(dialog).toContainText("12 号窗口");
  await expect(dialog.getByRole("link", { name: /导航/ })).toHaveCount(0);
});

test("pending records stay marked and unnavigable", async ({ page }) => {
  await openPilot(page);
  const dialog = await openDetail(page, "待核实小馆");
  await expect(dialog).toContainText("信息待核实");
  await expect(dialog).toContainText("暂不开启导航");
  await expect(dialog.getByRole("link", { name: /导航/ })).toHaveCount(0);
});

test("filter regions and categories come from campus data", async ({
  page,
}) => {
  await openPilot(page);
  await page.getByRole("button", { name: "一起吃", exact: true }).click();
  await page.getByRole("button", { name: "发起饭局" }).click();
  await page.getByLabel("怎么称呼你").fill("小安");
  await page.getByRole("button", { name: "创建我的饭局" }).click();
  await expect(page.locator(".room-code")).toBeVisible();
  await page.getByRole("button", { name: /这一局怎么吃/ }).click();
  const filters = page.locator(".filters");
  await expect(filters.getByRole("button", { name: "东门夜市" })).toBeVisible();
  await expect(filters.getByRole("button", { name: "火锅" })).toBeVisible();
  await expect(filters.getByRole("button", { name: "校园食堂" })).toBeVisible();
});

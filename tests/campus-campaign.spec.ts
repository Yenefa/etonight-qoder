import { test, expect } from "@playwright/test";

const base = "http://127.0.0.1:8787";

test("campus switch filters the catalog and survives a reload", async ({
  page,
}) => {
  await page.goto(base);
  await expect(page.locator(".campus-button")).toContainText("郑州科技学院");
  await page.locator(".campus-button").click();
  await expect(page.locator(".campus-option")).toHaveCount(2);
  await page
    .locator(".campus-option", { hasText: "河南财经政法大学" })
    .click();
  await expect(page.locator(".campus-button")).toContainText(
    "河南财经政法大学",
  );
  await page.getByRole("button", { name: "美食图鉴" }).click();
  await expect(page.locator(".food-tile")).toHaveCount(3);
  await page.reload();
  await expect(page.locator(".campus-button")).toContainText(
    "河南财经政法大学",
  );
});

test("campaign banner shows, links into the task, and stays dismissed", async ({
  page,
}) => {
  await page.goto(base);
  const banner = page.locator(".campaign-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("一起补全真实店铺");
  await page.getByRole("button", { name: "去共建" }).click();
  await expect(page.locator(".ingredients-screen")).toBeVisible();
  await page.getByRole("button", { name: "返回首页" }).click();
  await expect(page.locator(".campaign-banner")).toBeVisible();
  await page.getByRole("button", { name: "关闭活动" }).click();
  await expect(page.locator(".campaign-banner")).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".campaign-banner")).toHaveCount(0);
});

test("campuses and campaigns APIs filter by campus", async ({ request }) => {
  const campuses = await (await request.get(`${base}/api/campuses`)).json();
  expect(campuses.campuses.map((item: { id: string }) => item.id)).toEqual([
    "zzist",
    "hncj",
  ]);
  const zzist = await (
    await request.get(`${base}/api/campaigns?campus=zzist`)
  ).json();
  expect(zzist.campaigns.map((item: { id: string }) => item.id)).toEqual([
    "fixture-campaign",
  ]);
  const hncj = await (
    await request.get(`${base}/api/campaigns?campus=hncj`)
  ).json();
  expect(hncj.campaigns.map((item: { id: string }) => item.id)).toEqual([
    "fixture-campaign",
    "hncj-only",
  ]);
});

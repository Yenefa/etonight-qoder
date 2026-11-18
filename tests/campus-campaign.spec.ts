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
  await expect(page.getByRole("heading", { name: "一起补全真实店铺" })).toBeVisible();
  await page.getByRole("link", { name: "返回首页" }).click();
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

test("a room freezes its campus and rejects a different campus at start", async ({
  request,
}) => {
  const token = "c".repeat(64);
  const created = await (
    await request.post(`${base}/api/rooms`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { name: "锁定甲", requestId: "lock-campus-0001", filters: { deckSize: 6, campusId: "zzist" } },
    })
  ).json();
  const code = created.room.code;
  expect(created.room.filters.campusId).toBe("zzist");
  await request.post(`${base}/api/rooms/${code}/join`, {
    headers: { Authorization: `Bearer ${"d".repeat(64)}` },
    data: { name: "锁定乙" },
  });
  const wrong = await request.post(`${base}/api/rooms/${code}/start`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { round: 1, filters: { deckSize: 6, campusId: "hncj" } },
  });
  expect(wrong.status()).toBe(409);
  expect((await wrong.json()).code).toBe("CAMPUS_LOCKED");
  const ok = await request.post(`${base}/api/rooms/${code}/start`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { round: 1, filters: { deckSize: 6, campusId: "zzist" } },
  });
  expect(ok.ok()).toBeTruthy();
});

test("a broken campaigns endpoint leaves the home page usable", async ({
  page,
}) => {
  await page.route("**/api/campaigns*", (route) => route.abort("failed"));
  await page.goto(base);
  await expect(page.getByRole("heading", { name: "今晚吃什么" })).toBeVisible();
  await expect(page.locator(".campaign-banner")).toHaveCount(0);
  await page.getByRole("button", { name: /食材合成/ }).click();
  await expect(page.locator(".ingredients-screen")).toBeVisible();
});

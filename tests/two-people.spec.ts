import { test, expect } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";

const base = "http://127.0.0.1:8787";
const shots = "../qa-screenshots";
async function person(
  browser: Browser,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  await page.goto(base);
  return { context, page };
}
async function createPair(browser: Browser) {
  const a = await person(browser),
    b = await person(browser);
  await a.page.getByRole("button", { name: "发起饭局" }).click();
  await a.page.getByLabel("怎么称呼你").fill("同学小安");
  await a.page.getByRole("button", { name: "创建我的饭局" }).click();
  await expect(a.page.locator(".room-code")).toBeVisible();
  const code = (await a.page.locator(".room-code").innerText()).trim();
  await b.page.getByRole("button", { name: "加入饭局" }).click();
  await b.page.getByLabel("怎么称呼你").fill("饭搭子小林");
  await b.page.getByLabel("朋友的饭局码").fill(code);
  await b.page.getByRole("button", { name: "加入这桌饭局" }).click();
  await expect(
    a.page.getByRole("button", { name: "人齐了，开始选餐" }),
  ).toBeEnabled();
  await a.page.getByRole("button", { name: /这一局怎么吃/ }).click();
  await a.page.getByRole("button", { name: "6 张", exact: true }).click();
  await a.page.getByRole("button", { name: "人齐了，开始选餐" }).click();
  await expect(a.page.locator(".swipe-card")).toBeVisible();
  await expect(b.page.locator(".swipe-card")).toBeVisible();
  return { a, b, code };
}
async function pick(page: Page, vote: boolean) {
  const oldName = await page.locator(".swipe-card h2").innerText();
  await page
    .getByRole("button", {
      name: vote ? "想吃这家" : "不想吃这家",
      exact: true,
    })
    .click();
  await expect(async () => {
    const card = page.locator(".swipe-card h2");
    if (await card.count()) expect(await card.innerText()).not.toBe(oldName);
    else
      await expect(page.locator(".waiting-results,.result-main")).toBeVisible();
  }).toPass({ timeout: 10000 });
}

test("two independent users complete a real intersection; refresh restores votes; replay needs both", async ({
  browser,
}) => {
  await mkdir(shots, { recursive: true });
  const { a, b } = await createPair(browser);
  try {
    await expect(a.page.locator(".swipe-card h2")).toHaveText(
      await b.page.locator(".swipe-card h2").innerText(),
    );
    await a.page.screenshot({ path: `${shots}/02-swipe.png`, fullPage: true });
    // Each browser independently presses its own vote controls.
    for (let i = 0; i < 6; i++) await pick(a.page, i < 3);
    await expect(
      a.page.getByRole("heading", { name: "你的心动，已送达。" }),
    ).toBeVisible();
    await b.page.reload();
    await expect(b.page.locator(".swipe-card")).toBeVisible();
    await expect(b.page.locator(".swipe-progress b")).toContainText("1 / 6");
    for (let i = 0; i < 6; i++) {
      await pick(b.page, i === 1 || i === 2 || i === 4);
      if (i === 1) {
        await b.page.reload();
        await expect(b.page.locator(".swipe-progress b")).toContainText(
          "3 / 6",
        );
      }
    }
    await expect(a.page.locator(".winner-info h2")).toBeVisible();
    await expect(b.page.locator(".winner-info h2")).toHaveText(
      await a.page.locator(".winner-info h2").innerText(),
    );
    await expect(a.page.locator(".result-head p")).toContainText(
      "2 家共同心动",
    );
    await expect(
      a.page.getByRole("link", { name: "打开地图导航" }),
    ).toHaveCount(0);
    await a.page.waitForTimeout(900);
    await a.page.screenshot({ path: `${shots}/03-match.png`, fullPage: true });
    await a.page.getByRole("button", { name: "再选一次", exact: true }).click();
    await expect(
      a.page.getByRole("button", { name: "已准备好，等饭搭子再来一轮" }),
    ).toBeDisabled();
    await expect(b.page.locator(".winner-info h2")).toBeVisible();
    await b.page.getByRole("button", { name: "再选一次", exact: true }).click();
    await expect(
      a.page.getByRole("button", { name: "人齐了，开始选餐" }),
    ).toBeVisible();
    await expect(
      b.page.getByRole("button", { name: "等待发起人开始" }),
    ).toBeVisible();
    await expect(a.page.locator(".room-header")).toContainText("第 2 轮");
  } finally {
    await a.context.close();
    await b.context.close();
  }
});

test("no shared choices shows a useful empty state; swipe gesture and room-full errors work", async ({
  browser,
}) => {
  const { a, b, code } = await createPair(browser);
  const c = await person(browser);
  try {
    await c.page.goto(`${base}/?room=${code}`);
    await c.page.getByRole("button", { name: "加入这桌饭局" }).click();
    await expect(c.page.getByRole("alert")).toContainText("坐满两个人");
    const card = a.page.locator(".swipe-card");
    const box = (await card.boundingBox())!;
    const oldName = await a.page.locator(".swipe-card h2").innerText();
    await a.page.mouse.move(box.x + box.width / 2, box.y + 130);
    await a.page.mouse.down();
    await a.page.mouse.move(box.x + box.width / 2 + 140, box.y + 120, {
      steps: 10,
    });
    await a.page.mouse.up();
    await expect(a.page.locator(".swipe-card h2")).not.toHaveText(oldName);
    for (let i = 1; i < 6; i++) await pick(a.page, true);
    for (let i = 0; i < 6; i++) await pick(b.page, false);
    await expect(
      a.page.getByRole("heading", { name: "默契还差一小口。" }),
    ).toBeVisible();
    await expect(
      b.page.getByRole("heading", { name: "默契还差一小口。" }),
    ).toBeVisible();
    await a.page.screenshot({
      path: `${shots}/04-no-match.png`,
      fullPage: true,
    });
  } finally {
    await a.context.close();
    await b.context.close();
    await c.context.close();
  }
});

test("home, food details, local favorites, mobile widths and offline errors", async ({
  browser,
}) => {
  const { context, page } = await person(browser);
  const runtimeErrors: string[] = [];
  page.on("pageerror", (e) => runtimeErrors.push(e.message));
  try {
    await expect(page.locator(".mini-food").first()).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${shots}/01-home.png`, fullPage: true });
    await page.locator(".mini-food").first().click();
    await expect(page.getByRole("dialog")).toContainText(
      "没有已核实的真实地址和坐标",
    );
    await page.getByRole("button", { name: "收藏这份心动" }).click();
    await page.getByRole("button", { name: "关闭弹窗" }).click();
    await page.getByRole("button", { name: "我的收藏", exact: true }).click();
    await expect(page.locator(".food-tile")).toHaveCount(1);
    await page.reload();
    await page.getByRole("button", { name: "我的收藏", exact: true }).click();
    await expect(page.locator(".food-tile")).toHaveCount(1);
    for (const width of [320, 390, 480, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(width);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "一起吃", exact: true }).click();
    await context.setOffline(true);
    await page.getByRole("button", { name: "发起饭局" }).click();
    await page.getByRole("button", { name: "创建我的饭局" }).click();
    await expect(page.getByRole("alert")).toContainText("暂时连不上选餐服务");
    expect(runtimeErrors).toEqual([]);
  } finally {
    await context.close();
  }
});

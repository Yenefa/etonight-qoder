import { test, expect } from "@playwright/test";

const base = "http://127.0.0.1:8787";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
  "base64",
);

test.skip(
  process.env.E2E_BACKEND === "sites",
  "community backend is the local Python reference only",
);

test("bottom navigation order is identical on app pages and the community feed", async ({ page }) => {
  const expected = ["一起吃", "美食图鉴", "饭搭子", "我的收藏"];
  for (const path of ["/", "/?tab=favorites", "/community"]) {
    await page.goto(`${base}${path}`);
    await expect(page.locator("nav.bottom-nav")).toBeVisible();
    const labels = await page.locator("nav.bottom-nav > a, nav.bottom-nav > button").allInnerTexts();
    expect(labels.map((label) => label.trim())).toEqual(expected);
  }
});

test("community shell and bottom nav match the app widths", async ({ page }) => {
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${base}/`);
    await expect(page.locator(".app-shell")).toBeVisible();
    const appShell = await page.locator(".app-shell").evaluate((el) => el.getBoundingClientRect().width);
    const appNav = await page.locator("nav.bottom-nav").evaluate((el) => el.getBoundingClientRect().width);

    await page.goto(`${base}/community`);
    await expect(page.locator(".app-shell")).toBeVisible();
    const feedShell = await page.locator(".app-shell").evaluate((el) => el.getBoundingClientRect().width);
    const feedNav = await page.locator("nav.bottom-nav").evaluate((el) => el.getBoundingClientRect().width);

    expect(feedShell, `shell width at ${width}px`).toBe(appShell);
    expect(feedNav, `nav width at ${width}px`).toBe(appNav);
  }
});
test("comment images and comment sort work", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const body = `带图评论 ${Date.now()}`;
  try {
    await login(page, `comment-${Date.now()}@example.com`);
    const feed = await (await page.request.get(`${base}/api/community/feed`)).json();
    const post = feed.posts.find((item: { status: string }) => item.status === "published");
    await page.goto(`${base}/community/post/${post.id}`);
    await page.locator("#comment-input").fill(body);
    await page.locator("#comment-photos").setInputFiles({
      name: "comment.png",
      mimeType: "image/png",
      buffer: PNG,
    });
    await page.locator("#comment-form button[type=submit]").click();
    const comment = page.locator(".comment", { hasText: body });
    await expect(comment).toBeVisible();
    await expect(comment.locator(".comment-media img")).toHaveCount(1);
    await page.locator(".comment-sort button", { hasText: "带图" }).click();
    await expect(page.locator(".comment-sort button.active")).toHaveText("带图");
    await expect(page.locator(".comment", { hasText: body })).toBeVisible();
    await page.locator(".comment-sort button", { hasText: "最有帮助" }).click();
    await expect(page.locator(".comment-sort button.active")).toHaveText("最有帮助");
  } finally {
    await context.close();
  }
});

test("composer preview shows the current draft", async ({ page }) => {
  await login(page, `preview-${Date.now()}@example.com`);
  await page.goto(`${base}/community/new`);
  await page.locator("#post-title").fill("预览测试标题");
  await page.locator("#post-body").fill("预览测试正文，确认发布前能看到草稿。");
  await page.locator("[data-action=preview-post]").click();
  await expect(page.locator(".preview-modal")).toBeVisible();
  await expect(page.locator(".preview-modal")).toContainText("预览测试标题");
  await expect(page.locator(".preview-modal")).toContainText("预览测试正文");
  await page.locator(".preview-modal .modal-close").click();
  await expect(page.locator(".preview-modal")).toHaveCount(0);
});

test("admin queue exposes context filters and weekly health", async ({ page }) => {
  await adminLogin(page);
  await page.getByRole("button", { name: /审核队列/ }).click();
  await expect(page.locator(".review-card").first()).toBeVisible();
  await expect(page.locator(".review-context").first()).toBeVisible();
  await expect(page.locator(".context-block", { hasText: "作者上下文" })).toBeVisible();
  await page.getByRole("button", { name: "高风险", exact: true }).click();
  await expect(page.locator(".review-card").first()).toBeVisible();
  await page.getByRole("button", { name: "概览", exact: true }).click();
  await expect(page.locator(".health-day")).toHaveCount(7);
});


async function login(page: import("@playwright/test").Page, email: string) {
  await page.goto(`${base}/community`);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.locator("#login-email").fill(email);
  await page.getByRole("button", { name: "获取验证码" }).click();
  await expect(page.locator("#login-code")).not.toHaveValue("");
  await page.locator("#login-form").getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.locator(".avatar-btn")).toBeVisible();
}

async function adminLogin(page: import("@playwright/test").Page) {
  await page.goto(`${base}/admin/community`);
  await page.locator("#passcode").fill("test-admin");
  await page.getByRole("button", { name: "进入后台" }).click();
  await expect(page.locator("#dashboard")).toBeVisible();
}

test("community feed, user review post and comment work end to end", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const title = `E2E 晒图 ${Date.now()}`;
  try {
    await page.goto(`${base}/community`);
    await expect(page.getByRole("heading", { name: "饭搭子" })).toBeVisible();
    await expect(page.locator(".post-card")).toHaveCount(4);
    await expect(page.locator(".post-card", { hasText: "第二份半价" })).toBeVisible();

    await login(page, `community-${Date.now()}@example.com`);
    await page.goto(`${base}/community/new`);
    await expect(page.locator(".kind-grid button.active")).toHaveText("晒图");
    await page.locator("#post-title").fill(title);
    await page.locator("#post-body").fill("皮薄馅足，虾仁看得到。建议趁热吃，凉了皮会硬。");
    await page.locator("#photo-input").setInputFiles({
      name: "review.png",
      mimeType: "image/png",
      buffer: PNG,
    });
    await expect(page.locator(".upload-box .thumb")).toHaveCount(1);
    await page.locator("#authorize").check();
    await page.locator("#rules").check();
    await page.getByRole("button", { name: "发布", exact: true }).click();
    await expect(page).toHaveURL(/\/community\/post\//);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.locator(".detail-type")).toContainText("同学晒图");

    await page.locator("#comment-input").fill("这条评论来自 E2E。");
    await page.locator("#comment-form button[type=submit]").click();
    await expect(page.locator(".comment", { hasText: "这条评论来自 E2E。" })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("merchant offer enters the admin queue and can be approved", async ({ browser }) => {
  const userContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const adminContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await userContext.newPage();
  const admin = await adminContext.newPage();
  const title = `E2E 商家优惠 ${Date.now()}`;
  try {
    await login(page, "demo-offer@demo.local");
    await page.goto(`${base}/community/new`);
    await expect(page.locator(".kind-grid button.active")).toHaveText("优惠活动");
    await page.locator("#post-title").fill(title);
    await page.locator("#post-body").fill("今晚现做，数量有限。");
    await page.locator("#offer-deal").fill("立减 2 元");
    await page.locator("#offer-price").fill("8");
    await page.locator("#offer-original").fill("10");
    await page.locator("#offer-quota").fill("10");
    await page.locator("#offer-usage").fill("到店出示本帖；每天限 10 份。");
    await page.locator("#authorize").check();
    await page.locator("#rules").check();
    await page.getByRole("button", { name: "提交审核", exact: true }).click();
    await expect(page).toHaveURL(/\/community\/me/);
    await expect(page.locator(".my-post", { hasText: title })).toContainText("审核中");

    await adminLogin(admin);
    await admin.getByRole("button", { name: /审核队列/ }).click();
    const card = admin.locator(".review-card", { hasText: title });
    await expect(card).toBeVisible();
    admin.on("dialog", (dialog) => dialog.accept("E2E 资料核实通过"));
    await card.getByRole("button", { name: "通过并发布" }).click();
    await expect(admin.locator("#toast")).toContainText("已通过并发布");

    await page.goto(`${base}/community`);
    await expect(page.locator(".post-card", { hasText: title })).toBeVisible();
  } finally {
    await userContext.close();
    await adminContext.close();
  }
});

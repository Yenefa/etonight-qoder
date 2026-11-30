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

async function login(page: import("@playwright/test").Page, email: string) {
  await page.goto(`${base}/contribute.html`);
  await page.getByLabel("邮箱").fill(email);
  await page.getByRole("button", { name: "获取验证码" }).click();
  await expect(page.locator("#auth-verify")).toBeVisible();
  await expect(page.locator("#code")).not.toHaveValue("");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.locator("#account-card")).toBeVisible();
}

test("email login, photo submission, admin approval and points work end to end", async ({
  browser,
}) => {
  const userContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const adminContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await userContext.newPage();
  const admin = await adminContext.newPage();
  const name = `E2E 冒烟小馆 ${Date.now()}`;
  try {
    await login(page, `e2e-${Date.now()}@example.com`);
    await expect(page.locator("#points")).toHaveText("0");
    await page.locator("#name").fill(name);
    await page.locator("#address").fill("东门夜市 1 号");
    await page.locator("#lat").fill("34.75");
    await page.locator("#lng").fill("113.62");
    await page.locator("#photos").setInputFiles({
      name: "store.png",
      mimeType: "image/png",
      buffer: PNG,
    });
    await page.locator("#authorize").check();
    await page.getByRole("button", { name: "提交审核" }).click();
    await expect(page.locator("#submit-notice")).toContainText("已提交");
    await expect(page.locator("#mine-list")).toContainText(name);
    await expect(page.locator("#mine-list")).toContainText("待审核");

    await admin.goto(`${base}/admin.html`);
    await admin.getByLabel("管理员口令").fill("test-admin");
    await admin.getByRole("button", { name: "进入后台" }).click();
    await expect(admin.locator("#dashboard")).toBeVisible();
    const row = admin.locator(".submission", { hasText: name });
    await expect(row).toBeVisible();
    admin.on("dialog", (dialog) => dialog.accept("E2E 审核通过"));
    await row.getByRole("button", { name: "通过 +50" }).click();
    await expect(admin.locator("#submission-notice")).toContainText("已通过");
    await expect(admin.locator(".submission", { hasText: name })).toContainText("已通过");

    await page.reload();
    await expect(page.locator("#account-card")).toBeVisible();
    await expect(page.locator("#points")).toHaveText("50");
    await expect(page.locator("#mine-list")).toContainText("已通过");
  } finally {
    await userContext.close();
    await adminContext.close();
  }
});

test("duplicate names are flagged and admin campaign CRUD updates the public list", async ({
  browser,
}) => {
  const userContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const adminContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await userContext.newPage();
  const admin = await adminContext.newPage();
  const duplicateName = `重复小馆 ${Date.now()}`;
  const campaignTitle = `E2E 活动 ${Date.now()}`;
  try {
    await login(page, `dup-${Date.now()}@example.com`);
    const fillAndSubmit = async (name: string, photoName: string) => {
      await page.locator("#name").fill(name);
      await page.locator("#address").fill("东门夜市 2 号");
      await page.locator("#lat").fill("34.7501");
      await page.locator("#lng").fill("113.6201");
      await page.locator("#photos").setInputFiles({
        name: photoName,
        mimeType: "image/png",
        buffer: PNG,
      });
      await page.locator("#authorize").check();
      await page.getByRole("button", { name: "提交审核" }).click();
      await expect(page.getByRole("button", { name: "提交审核" })).toBeEnabled();
    };
    await fillAndSubmit(duplicateName, "store-1.png");
    await expect(page.locator("#submit-notice")).toContainText("已提交");
    await fillAndSubmit(duplicateName, "store-2.png");
    await expect(page.locator("#submit-notice")).toContainText("已经在目录里或已有人提交");
    await fillAndSubmit(`${duplicateName}分店`, "store-3.png");
    await expect(page.locator("#submit-notice")).toContainText("疑似与");

    await admin.goto(`${base}/admin.html`);
    await admin.getByLabel("管理员口令").fill("test-admin");
    await admin.getByRole("button", { name: "进入后台" }).click();
    await expect(admin.locator("#dashboard")).toBeVisible();
    await admin.getByRole("button", { name: "活动 CRUD" }).click();
    await admin.locator("#c-title").fill(campaignTitle);
    await admin.locator("#c-subtitle").fill("E2E 活动副标题");
    await admin.locator("#c-cta").fill("去看看");
    await admin.locator("#c-link-type").selectOption("internal");
    await admin.locator("#c-link-url").fill("community");
    await admin.locator("#c-priority").fill("30");
    await admin.getByRole("button", { name: "保存活动" }).click();
    await expect(admin.locator("#campaign-notice")).toContainText("已保存");
    await expect(admin.locator("#campaign-list")).toContainText(campaignTitle);
    const campaigns = await (
      await admin.request.get(`${base}/api/campaigns?campus=zzist`)
    ).json();
    expect(campaigns.campaigns.map((item: { title: string }) => item.title)).toContain(
      campaignTitle,
    );
  } finally {
    await userContext.close();
    await adminContext.close();
  }
});

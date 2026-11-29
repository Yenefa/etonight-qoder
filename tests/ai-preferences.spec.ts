import { test, expect } from "@playwright/test";
import type { Page, Route } from "@playwright/test";
import type { AiParseRequest, AiParseResponse } from "../src/features/ingredients/ai-contract";

const requestId = "01JAZ8M6V8Q2W7E9N4R5T6Y8H0";
const prompt = "想吃番茄鸡蛋，清淡一点，不要牛肉";
const success: AiParseResponse = {
  ok: true,
  requestId,
  preferences: {
    ingredientIds: ["tomato", "egg"],
    avoidIngredientIds: ["beef"],
    staple: "any",
    flavor: "light",
  },
  unsupported: ["budget"],
  summary: "番茄、鸡蛋；清淡；不吃牛肉",
  usage: { remaining: 9, dailyLimit: 10 },
};

type Plate = {
  selected: string[];
  staple: "any" | "rice" | "noodles";
  flavor: "any" | "filling" | "light" | "quick";
  avoid: string[];
};

const potatoPlate: Plate = {
  selected: ["potato"],
  staple: "rice",
  flavor: "filling",
  avoid: ["onion"],
};

async function openIngredients(page: Page, plate?: Plate) {
  if (plate) {
    await page.addInitScript((value) => {
      localStorage.setItem("te-ingredient-plate", JSON.stringify(value));
    }, plate);
  }
  await page.goto("/");
  await page.getByRole("button", { name: /食材合成/ }).click();
  await expect(page.getByRole("heading", { name: /合成一下/ })).toBeVisible();
}

async function readPlate(page: Page): Promise<Plate> {
  return page.evaluate(() => JSON.parse(localStorage.getItem("te-ingredient-plate") ?? "null"));
}

async function parsePrompt(page: Page, text = prompt) {
  await page.getByLabel("自然语言需求").fill(text);
  await page.getByRole("button", { name: "解析需求", exact: true }).click();
}

async function fulfillSuccess(route: Route, body: AiParseRequest) {
  await route.fulfill({
    json: {
      ...success,
      requestId: body.requestId,
      preferences: { ...success.preferences, ingredientIds: [], avoidIngredientIds: [], flavor: "any" },
      unsupported: [],
      summary: "暂无具体偏好",
    },
  });
}

type Rgb = [number, number, number];

function parseRgb(value: string): Rgb {
  const channels = value.match(/[\d.]+/g)?.map(Number);
  if (!channels || channels.length < 3) throw new Error(`Expected an RGB color, received ${value}`);
  const scale = /^color\(\s*srgb\b/i.test(value.trim()) ? 255 : 1;
  return [channels[0] * scale, channels[1] * scale, channels[2] * scale];
}

function relativeLuminance([red, green, blue]: Rgb) {
  const [r, g, b] = [red, green, blue].map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(foreground: string, background: string) {
  const foregroundLuminance = relativeLuminance(parseRgb(foreground));
  const backgroundLuminance = relativeLuminance(parseRgb(background));
  return (Math.max(foregroundLuminance, backgroundLuminance) + 0.05)
    / (Math.min(foregroundLuminance, backgroundLuminance) + 0.05);
}

test("preview requires confirmation before changing the plate", async ({ page }) => {
  const requests: AiParseRequest[] = [];
  await page.route("**/api/ai/preferences/parse", async (route) => {
    const body = route.request().postDataJSON() as AiParseRequest;
    requests.push(body);
    expect(body.text).toBe(prompt);
    expect(body.requestId).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    await route.fulfill({ json: { ...success, requestId: body.requestId } });
  });
  await openIngredients(page);

  const input = page.getByLabel("自然语言需求", { exact: true });
  await expect(input).toHaveAccessibleDescription(/只解析食材、忌口、主食和口味/);
  await input.fill(prompt);
  await expect(page.getByText("16/200", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "解析需求", exact: true }).click();

  const preview = page.getByRole("region", { name: "偏好预览" });
  await expect(preview.getByText(success.summary, { exact: true })).toBeVisible();
  await expect(preview.getByRole("group", { name: "想吃" })).toContainText("番茄");
  await expect(preview.getByRole("group", { name: "想吃" })).toContainText("鸡蛋");
  await expect(preview.getByRole("group", { name: "忌口" })).toContainText("牛肉");
  await expect(preview.getByRole("group", { name: "主食" })).toContainText("随心");
  await expect(preview.getByRole("group", { name: "口味" })).toContainText("清淡");
  await expect(preview.getByText("预算", { exact: true })).toBeVisible();
  await expect(preview.getByText(/今日还可解析 9 次/)).toBeVisible();
  await expect(page.getByRole("button", { name: "应用到此餐盘" })).toBeVisible();
  await expect.poll(() => readPlate(page)).toEqual({
    selected: [], staple: "any", flavor: "any", avoid: [],
  });
  expect(await page.evaluate(() => JSON.stringify([
    ...Object.entries(localStorage),
    ...Object.entries(sessionStorage),
  ]))).not.toContain(prompt);

  await page.getByRole("button", { name: "应用到此餐盘" }).click();
  await expect.poll(async () => (await readPlate(page)).selected.slice().sort()).toEqual(["egg", "tomato"]);
  await expect(page.getByRole("button", { name: "把番茄拿出餐盘" })).toBeVisible();
  await expect(page.getByRole("button", { name: "把鸡蛋拿出餐盘" })).toBeVisible();
  await expect(page.getByText("忌牛肉")).toBeVisible();
  await expect(page.getByRole("heading", { name: /按这盘，可以做/ })).toBeVisible();
  expect(requests).toHaveLength(1);
});

test("AI request survives the joined takeover timeout budget", async ({ page }) => {
  await page.clock.install();
  let release!: () => void;
  let markSeen!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const seen = new Promise<void>((resolve) => { markSeen = resolve; });
  await page.route("**/api/ai/preferences/parse", async (route) => {
    markSeen();
    await gate;
    const body = route.request().postDataJSON() as AiParseRequest;
    await route.fulfill({ json: { ...success, requestId: body.requestId } });
  });
  await openIngredients(page);
  await parsePrompt(page);
  await seen;
  await page.clock.fastForward(20_000);
  release();
  await expect(page.getByRole("region", { name: "偏好预览" }).getByText(success.summary, { exact: true })).toBeVisible();
});

test("applies valid staple ingredient ids without breaking plate rendering", async ({ page }) => {
  const body: AiParseResponse = {
    ok: true,
    requestId,
    preferences: {
      ingredientIds: ["tomato", "rice", "noodles"],
      avoidIngredientIds: ["onion"],
      staple: "noodles",
      flavor: "quick",
    },
    unsupported: [],
    summary: "番茄、米饭、面条；面条；快手；不吃洋葱",
    usage: { remaining: 8, dailyLimit: 10 },
  };
  await page.route("**/api/ai/preferences/parse", async (route) => {
    const parsed = route.request().postDataJSON() as AiParseRequest;
    await route.fulfill({ json: { ...body, requestId: parsed.requestId } });
  });
  await openIngredients(page);
  await parsePrompt(page);
  await page.getByRole("button", { name: "应用到此餐盘" }).click();

  await expect(page.getByRole("button", { name: "把番茄拿出餐盘" })).toBeVisible();
  await expect(page.getByRole("button", { name: "把米饭拿出餐盘" })).toBeVisible();
  await expect(page.getByRole("button", { name: "把面条拿出餐盘" })).toBeVisible();
  await expect(page.getByText("忌洋葱")).toBeVisible();
  await expect.poll(() => readPlate(page)).toEqual({
    selected: ["tomato", "rice", "noodles"],
    staple: "noodles",
    flavor: "quick",
    avoid: ["onion"],
  });
  await page.reload();
  await page.getByRole("button", { name: /食材合成/ }).click();
  await expect(page.getByRole("button", { name: "把米饭拿出餐盘" })).toBeVisible();
  await expect(page.getByRole("button", { name: "把面条拿出餐盘" })).toBeVisible();
});

test("cancel discards the preview and leaves the current plate unchanged", async ({ page }) => {
  await page.route("**/api/ai/preferences/parse", async (route) => {
    const body = route.request().postDataJSON() as AiParseRequest;
    await route.fulfill({ json: { ...success, requestId: body.requestId } });
  });
  await openIngredients(page, potatoPlate);
  await parsePrompt(page);

  await expect(page.getByRole("region", { name: "偏好预览" })).toBeVisible();
  await page.getByRole("region", { name: "偏好预览" }).getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("region", { name: "偏好预览" })).toHaveCount(0);
  await expect.poll(() => readPlate(page)).toEqual(potatoPlate);
  await expect(page.getByRole("button", { name: "把土豆拿出餐盘" })).toBeVisible();
  await expect(page.getByRole("heading", { name: /按这盘，可以做/ })).toHaveCount(0);
});

test("cancel during loading aborts the request and ignores its late response", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let settled!: () => void;
  const handled = new Promise<void>((resolve) => { settled = resolve; });
  await page.route("**/api/ai/preferences/parse", async (route) => {
    try {
      await gate;
      const body = route.request().postDataJSON() as AiParseRequest;
      await route.fulfill({ json: { ...success, requestId: body.requestId } }).catch(() => {});
    } finally {
      settled();
    }
  });
  await openIngredients(page, potatoPlate);
  await parsePrompt(page);

  const cancel = page.getByRole("button", { name: "取消解析", exact: true });
  await expect(cancel).toBeEnabled();
  await expect(page.getByRole("button", { name: "正在解析…", exact: true })).toBeDisabled();
  await cancel.click();
  await expect(page.getByRole("button", { name: "解析需求", exact: true })).toBeEnabled();
  release();
  await handled;

  await expect(page.getByRole("region", { name: "偏好预览" })).toHaveCount(0);
  await expect.poll(() => readPlate(page)).toEqual(potatoPlate);
});

test("failure keeps the plate and manual ingredient selection working", async ({ page }) => {
  await page.route("**/api/ai/preferences/parse", (route) => route.fulfill({
    status: 502,
    json: { error: "provider secret raw response", code: "AI_PROVIDER_ERROR" },
  }));
  await openIngredients(page, potatoPlate);
  await parsePrompt(page);

  await expect(page.getByRole("alert")).toHaveText("AI 暂时不可用，请继续手动选择");
  await expect(page.getByText(/provider secret raw response/)).toHaveCount(0);
  await expect.poll(() => readPlate(page)).toEqual(potatoPlate);
  await page.getByRole("button", { name: "选择番茄" }).click();
  await expect(page.getByRole("button", { name: "把番茄拿出餐盘" })).toBeVisible();
  await expect.poll(async () => (await readPlate(page)).selected.slice().sort()).toEqual(["potato", "tomato"]);
});

test("retries reuse the request id and editing text invalidates it and the preview", async ({ page }) => {
  const requests: AiParseRequest[] = [];
  await page.route("**/api/ai/preferences/parse", async (route) => {
    const body = route.request().postDataJSON() as AiParseRequest;
    requests.push(body);
    if (requests.length === 1) {
      await route.fulfill({ status: 503, json: { error: "raw", code: "AI_DISABLED" } });
      return;
    }
    await fulfillSuccess(route, body);
  });
  await openIngredients(page);
  await parsePrompt(page, `  ${prompt}  `);
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "解析需求", exact: true }).click();
  await expect(page.getByRole("region", { name: "偏好预览" })).toBeVisible();
  expect(requests[0].requestId).toBe(requests[1].requestId);
  expect(requests[0].text).toBe(prompt);

  await page.getByLabel("自然语言需求").fill("只要鸡蛋");
  await expect(page.getByRole("region", { name: "偏好预览" })).toHaveCount(0);
  await page.getByRole("button", { name: "解析需求", exact: true }).click();
  await expect(page.getByRole("region", { name: "偏好预览" })).toBeVisible();
  expect(requests[2].requestId).not.toBe(requests[1].requestId);
});

test("an older response cannot overwrite the newer preview", async ({ page }) => {
  let releaseOld!: () => void;
  const oldGate = new Promise<void>((resolve) => { releaseOld = resolve; });
  let oldSettled!: () => void;
  const oldHandled = new Promise<void>((resolve) => { oldSettled = resolve; });
  const requests: AiParseRequest[] = [];
  await page.route("**/api/ai/preferences/parse", async (route) => {
    const body = route.request().postDataJSON() as AiParseRequest;
    requests.push(body);
    if (requests.length === 1) {
      try {
        await oldGate;
        await route.fulfill({
          json: {
            ...success,
            requestId: body.requestId,
            preferences: { ingredientIds: ["tomato"], avoidIngredientIds: [], staple: "any", flavor: "any" },
            unsupported: [],
            summary: "番茄",
          },
        }).catch(() => {});
      } finally {
        oldSettled();
      }
      return;
    }
    await route.fulfill({
      json: {
        ...success,
        requestId: body.requestId,
        preferences: { ingredientIds: ["egg"], avoidIngredientIds: [], staple: "any", flavor: "light" },
        unsupported: [],
        summary: "鸡蛋；清淡",
      },
    });
  });
  await openIngredients(page);
  await parsePrompt(page, "先要番茄");
  await expect(page.getByRole("button", { name: "正在解析…", exact: true })).toBeDisabled();
  await parsePrompt(page, "改要鸡蛋，清淡");
  const preview = page.getByRole("region", { name: "偏好预览" });
  await expect(preview.getByText("鸡蛋；清淡", { exact: true })).toBeVisible();

  releaseOld();
  await oldHandled;
  await expect(preview.getByText("鸡蛋；清淡", { exact: true })).toBeVisible();
  await expect(preview.getByText("番茄", { exact: true })).toHaveCount(0);
  expect(requests[0].requestId).not.toBe(requests[1].requestId);
});

test("empty and 201-code-point input cannot submit, while 200 emoji can", async ({ page }) => {
  const requests: AiParseRequest[] = [];
  await page.route("**/api/ai/preferences/parse", async (route) => {
    const body = route.request().postDataJSON() as AiParseRequest;
    requests.push(body);
    await fulfillSuccess(route, body);
  });
  await openIngredients(page);
  const input = page.getByLabel("自然语言需求", { exact: true });
  const parse = page.getByRole("button", { name: "解析需求", exact: true });

  await input.fill("   ");
  await expect(page.getByText("3/200", { exact: true })).toBeVisible();
  await expect(parse).toBeDisabled();
  await input.fill("🍅".repeat(200));
  await expect(page.getByText("200/200", { exact: true })).toBeVisible();
  await expect(parse).toBeEnabled();
  await parse.click();
  await expect(page.getByRole("region", { name: "偏好预览" })).toBeVisible();
  expect(requests).toHaveLength(1);
  expect([...requests[0].text]).toHaveLength(200);

  await input.fill("🍅".repeat(201));
  await expect(page.getByText("201/200", { exact: true })).toBeVisible();
  await expect(parse).toBeDisabled();
  await expect(page.getByRole("region", { name: "偏好预览" })).toHaveCount(0);
});

for (const code of ["AI_DISABLED", "AI_NOT_CONFIGURED"]) {
  test(`${code} shows local-only guidance without blocking manual controls`, async ({ page }) => {
    await page.route("**/api/ai/preferences/parse", (route) => route.fulfill({
      status: 503,
      json: { error: `raw ${code}`, code },
    }));
    await openIngredients(page);
    await parsePrompt(page);
    await expect(page.getByRole("alert")).toHaveText("AI 暂时不可用，请继续手动选择");
    await expect(page.getByText(new RegExp(`raw ${code}`))).toHaveCount(0);
    await page.getByRole("button", { name: "选择鸡蛋" }).click();
    await expect(page.getByRole("button", { name: "把鸡蛋拿出餐盘" })).toBeVisible();
  });
}

const malformedResponses: Array<{ name: string; value: unknown; raw?: string }> = [
  { name: "extra response keys", value: { ...success, modelText: "raw model free text" }, raw: "raw model free text" },
  { name: "mismatched request id", value: { ...success, requestId: "a".repeat(32) } },
  { name: "extra nested preference keys", value: { ...success, preferences: { ...success.preferences, dishes: ["raw"] } }, raw: "raw" },
  { name: "unknown unsupported codes", value: { ...success, unsupported: ["calories"] } },
  { name: "negative remaining quota", value: { ...success, usage: { remaining: -1, dailyLimit: 10 } } },
  { name: "zero daily limit", value: { ...success, usage: { remaining: 0, dailyLimit: 0 } } },
  { name: "free-text summary", value: { ...success, summary: "provider free text must never render" }, raw: "provider free text must never render" },
];

for (const fixture of malformedResponses) {
  test(`rejects ${fixture.name} before rendering a preview`, async ({ page }) => {
    await page.route("**/api/ai/preferences/parse", async (route) => {
      const parsed = route.request().postDataJSON() as AiParseRequest;
      const response = fixture.name === "mismatched request id"
        ? fixture.value
        : { ...(fixture.value as Record<string, unknown>), requestId: parsed.requestId };
      await route.fulfill({ json: response });
    });
    await openIngredients(page, potatoPlate);
    await parsePrompt(page);
    await expect(page.getByRole("alert")).toHaveText("AI 暂时不可用，请继续手动选择");
    await expect(page.getByRole("region", { name: "偏好预览" })).toHaveCount(0);
    if (fixture.raw) await expect(page.getByText(fixture.raw, { exact: false })).toHaveCount(0);
    await expect.poll(() => readPlate(page)).toEqual(potatoPlate);
  });
}

test("parses Chromium srgb colors and legacy rgb colors on the same scale", () => {
  expect(parseRgb("color(srgb 0.2 0.4 0.6)")).toEqual([51, 102, 153]);
  expect(parseRgb("rgb(51, 102, 153)")).toEqual([51, 102, 153]);
});

test("reduced motion keeps labelled controls, 44px targets, AA contrast, and apply usable", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/ai/preferences/parse", async (route) => {
    const body = route.request().postDataJSON() as AiParseRequest;
    await route.fulfill({ json: { ...success, requestId: body.requestId } });
  });
  await openIngredients(page);
  const composer = page.locator(".ai-composer");
  const input = page.getByLabel("自然语言需求", { exact: true });
  const parse = page.getByRole("button", { name: "解析需求", exact: true });
  expect.soft(await composer.evaluate((element) => getComputedStyle(element).borderRadius)).toBe("14px");
  await composer.evaluate((element) => element.style.setProperty("--site-radius", "32px"));
  await expect.poll(() => composer.evaluate((element) => getComputedStyle(element).borderRadius)).toBe("22px");
  await composer.evaluate((element) => element.style.removeProperty("--site-radius"));
  expect.soft(await composer.evaluate((element) => getComputedStyle(element).padding)).toBe("16px");
  expect.soft(await input.evaluate((element) => getComputedStyle(element).minHeight)).toBe("84px");
  const placeholder = await input.evaluate((element) => ({
    foreground: getComputedStyle(element, "::placeholder").color,
    background: getComputedStyle(element).backgroundColor,
  }));
  expect.soft(contrastRatio(placeholder.foreground, placeholder.background), "placeholder contrast").toBeGreaterThanOrEqual(4.5);

  await parsePrompt(page);
  const apply = page.getByRole("button", { name: "应用到此餐盘" });
  const cancel = page.getByRole("button", { name: "取消", exact: true });
  await expect(apply).toBeVisible();
  await expect(cancel).toBeVisible();
  await expect(input).toBeVisible();

  for (const button of [apply, cancel, parse]) {
    const box = await button.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
    const motion = await button.evaluate((element) => {
      const style = getComputedStyle(element);
      return { animation: style.animationName, transition: style.transitionDuration, transform: style.transform };
    });
    expect(motion).toEqual({ animation: "none", transition: "0s", transform: "none" });
  }

  const readContrast = (button: typeof parse) => button.evaluate((element) => {
    const style = getComputedStyle(element);
    return { foreground: style.color, background: style.backgroundColor };
  }).then(({ foreground, background }) => contrastRatio(foreground, background));
  for (const [name, button] of [["parse", parse], ["apply", apply]] as const) {
    await page.mouse.move(0, 0);
    const normal = await button.evaluate((element) => {
      const style = getComputedStyle(element);
      return { foreground: style.color, background: style.backgroundColor };
    });
    expect.soft(contrastRatio(normal.foreground, normal.background), `${name} normal contrast`).toBeGreaterThanOrEqual(4.5);
    await button.hover();
    await expect.poll(() => readContrast(button), { message: `${name} hover contrast` }).toBeGreaterThanOrEqual(4.5);
  }

  await apply.click();
  await expect(page.getByRole("heading", { name: /按这盘，可以做/ })).toBeVisible();
});

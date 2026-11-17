import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";

const base = "http://127.0.0.1:8787";

async function openIngredients(page: Page) {
  await page.goto(base);
  await page.getByRole("button", { name: /食材合成/ }).click();
  await expect(page.getByRole("heading", { name: /合成一下/ })).toBeVisible();
}

async function compose(page: Page) {
  await page.getByRole("button", { name: /合成这盘看看/ }).click();
  await expect(page.locator(".compose-status")).not.toHaveText(/正在按你选的/);
}

test("quick start really composes dishes from the picked ingredients", async ({
  page,
}) => {
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/")) {
      posts.push(request.url());
    }
  });
  await openIngredients(page);
  await page.locator(".quick-start-list > button").first().click();

  await expect(page.locator(".compose-results")).toBeVisible();
  await expect(page.locator(".compose-status")).toContainText("找到");
  await expect(page.locator(".dish-card h3")).toHaveText("番茄鸡蛋面");
  await expect(page.locator(".dish-row")).toHaveCount(2);
  const naturalWidth = await page
    .locator(".dish-card .dish-photo > img")
    .evaluate((img: HTMLImageElement) => img.naturalWidth);
  expect(naturalWidth).toBeGreaterThan(0);
  const matched = await page
    .locator(".dish-card .dish-ingredients > li")
    .allInnerTexts();
  expect(matched.slice(0, 2)).toEqual(["番茄", "鸡蛋"]);
  expect(matched.at(-1)).toMatch(/^配(米饭|面条)$|^单吃$/);
  const pressed = await page
    .getByRole("button", { name: "移除番茄" })
    .getAttribute("aria-pressed");
  expect(pressed).toBe("true");
  expect(posts).toEqual([]);
});

test("staple lock and plate editing change the result set", async ({ page }) => {
  await openIngredients(page);
  await page.getByRole("button", { name: "选择番茄" }).click();
  await page.getByRole("button", { name: "选择鸡蛋" }).click();
  await compose(page);
  await expect(page.locator(".compose-results")).toBeVisible();

  await page.getByRole("button", { name: "面条", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "面条", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await compose(page);
  await expect(page.locator(".dish-card h3")).toHaveText("番茄鸡蛋面");
  await expect(page.locator(".compose-status")).toContainText("找到");

  await page.getByRole("button", { name: "米饭", exact: true }).click();
  await compose(page);
  await expect(page.locator(".dish-card h3")).toHaveText("番茄滑蛋饭");

  // Re-tapping the already-locked staple is a no-op, not a reset.
  await page.getByRole("button", { name: "米饭", exact: true }).click();
  await expect(page.locator(".compose-results")).toBeVisible();

  // Taking an ingredient off the plate clears the previous result until the
  // next composition, so the page never shows stale dishes for a new plate.
  await page.getByRole("button", { name: "把鸡蛋拿出餐盘" }).click();
  await expect(page.locator(".compose-results")).toHaveCount(0);
  await page.getByRole("button", { name: "随心", exact: true }).click();
  await compose(page);
  await expect(page.locator(".dish-card h3")).toHaveText("番茄汤面");
});

test("empty plate keeps compose disabled and explains what to do", async ({
  page,
}) => {
  await openIngredients(page);
  const composeButton = page.getByRole("button", { name: /合成这盘看看/ });
  await expect(composeButton).toBeDisabled();
  await expect(page.locator(".compose-results")).toHaveCount(0);
  await expect(page.locator(".compose-status")).toContainText("先挑一两样食材");

  await page.getByRole("button", { name: "选择鸡腿" }).click();
  await expect(composeButton).toBeEnabled();
  await compose(page);
  await expect(page.locator(".compose-empty")).toBeVisible();
  await expect(page.locator(".compose-empty h2")).toHaveText("还差一味");
  const unlockButtons = page.locator(".unlock-list > button");
  await expect(unlockButtons.first()).toBeVisible();
  const firstLabel = await unlockButtons.first().innerText();
  expect(firstLabel).toContain("解锁");
  // The unlock button names the dish it would open, not just a count.
  expect(firstLabel).toContain("拌面");

  await unlockButtons.first().click();
  await expect(page.locator(".compose-results")).toBeVisible();
  await expect(page.locator(".compose-status")).toContainText("找到");
});

test("a dish can be favourited and the choice survives a reload", async ({
  page,
}) => {
  await openIngredients(page);
  await page.locator(".quick-start-list > button").first().click();
  const heart = page.locator(".dish-card .dish-favorite");
  await expect(heart).toHaveAttribute("aria-pressed", "false");
  await heart.click();
  await expect(heart).toHaveAttribute("aria-pressed", "true");
  expect(
    await page.evaluate(() =>
      JSON.parse(localStorage.getItem("te-ingredient-favorites") ?? "[]"),
    ),
  ).toContain("tomato-egg-noodles");

  await page.reload();
  await page.getByRole("button", { name: /食材合成/ }).click();
  await page.locator(".quick-start-list > button").first().click();
  await expect(page.locator(".dish-card .dish-favorite")).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Saved dishes are not a dead end: they are listed and can be removed there.
  const savedSection = page.getByRole("region", { name: "我收藏的菜" });
  await expect(savedSection).toBeVisible();
  await expect(savedSection).toContainText("番茄鸡蛋面");
  await savedSection.getByRole("button", { name: "取消收藏番茄鸡蛋面" }).click();
  await expect(savedSection).toHaveCount(0);
  await expect(page.locator(".dish-card .dish-favorite")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
});

test("dragging an ingredient onto the plate selects it", async ({ page }) => {
  await openIngredients(page);
  const ingredient = page.getByRole("button", { name: "选择番茄" });
  const plate = page.locator(".mix-plate");
  const from = (await ingredient.boundingBox())!;
  const to = (await plate.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    to.x + to.width / 2,
    to.y + to.height / 2,
    { steps: 12 },
  );
  await page.mouse.up();
  await expect(
    page.getByRole("button", { name: "移除番茄" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".plated-item")).toHaveCount(1);
});

test("results say which plate items the dish did not use", async ({ page }) => {
  await openIngredients(page);
  for (const name of ["选择番茄", "选择鸡蛋", "选择土豆"]) {
    await page.getByRole("button", { name }).click();
  }
  await compose(page);
  await expect(page.locator(".compose-results")).toBeVisible();
  await expect(page.locator(".dish-card .dish-fit")).toContainText(
    "没用上：土豆",
  );
});

test("taste and avoid filters narrow the results and keep the plate honest", async ({
  page,
}) => {
  await openIngredients(page);
  await page.getByRole("button", { name: "选择番茄" }).click();
  await page.getByRole("button", { name: "选择鸡蛋" }).click();

  await page.getByRole("button", { name: "口味与忌口" }).click();
  await page.getByRole("button", { name: "忌口鸡蛋" }).click();
  // Ticking an avoid removes that ingredient from the plate.
  await expect(page.locator(".plated-item")).toHaveCount(1);
  await expect(page.locator(".active-filters")).toContainText("忌鸡蛋");

  await page.getByRole("button", { name: "清淡", exact: true }).click();
  await page.getByRole("button", { name: "口味与忌口" }).click();
  await compose(page);

  await expect(page.locator(".compose-results")).toBeVisible();
  await expect(page.locator(".dish-card h3")).toHaveText("糖拌番茄");
  await expect(page.locator(".dish-ingredients")).not.toContainText("鸡蛋");
  await expect(page.locator(".dish-card .dish-tags")).toContainText("清爽");
});

test("the plate, staple and filters survive leaving the page", async ({
  page,
}) => {
  await openIngredients(page);
  await page.getByRole("button", { name: "选择番茄" }).click();
  await page.getByRole("button", { name: "米饭", exact: true }).click();
  await page.getByRole("button", { name: "口味与忌口" }).click();
  await page.getByRole("button", { name: "下饭", exact: true }).click();

  await page.getByRole("button", { name: "返回首页" }).click();
  await page.getByRole("button", { name: /食材合成/ }).click();

  await expect(page.locator(".plated-item")).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "移除番茄" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("button", { name: "米饭", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".active-filters")).toContainText("下饭");
});

test("a picked ingredient flies into the plate instead of appearing there", async ({
  page,
}) => {
  await openIngredients(page);
  const samples = await page.evaluate(async () => {
    const button = document.querySelector(
      'button[aria-label="选择番茄"]',
    ) as HTMLButtonElement | null;
    button?.click();
    const start = performance.now();
    const points: Array<{ t: number; x: number; y: number }> = [];
    return await new Promise<typeof points>((resolve) => {
      function tick() {
        const image = document.querySelector(".plated-item img");
        if (image) {
          const rect = image.getBoundingClientRect();
          points.push({
            t: performance.now() - start,
            x: rect.x + rect.width / 2,
            y: rect.y + rect.height / 2,
          });
        }
        if (performance.now() - start < 450) requestAnimationFrame(tick);
        else resolve(points);
      }
      requestAnimationFrame(tick);
    });
  });

  const plate = (await page.locator(".mix-plate").boundingBox())!;
  const inside = (p: { x: number; y: number }) =>
    p.x > plate.x && p.x < plate.x + plate.width &&
    p.y > plate.y && p.y < plate.y + plate.height;

  expect(samples.length).toBeGreaterThan(5);
  // It must travel: at least one frame is still outside the plate's circle.
  expect(samples.some((point) => !inside(point))).toBe(true);
  // And it must land inside it, not stop halfway.
  expect(inside(samples.at(-1)!)).toBe(true);
});

test("reduced motion drops the fly but keeps the plate usable", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openIngredients(page);
  await page.getByRole("button", { name: "选择番茄" }).click();

  const item = (await page.locator(".plated-item").boundingBox())!;
  const plate = (await page.locator(".mix-plate").boundingBox())!;
  expect(item.x).toBeGreaterThan(plate.x);
  expect(item.x + item.width).toBeLessThan(plate.x + plate.width);

  const animation = await page.locator(".mix-plate").evaluate((element) => {
    element.classList.add("is-composing");
    const name = getComputedStyle(element).animationName;
    element.classList.remove("is-composing");
    return name;
  });
  expect(animation).toBe("none");

  await page.getByRole("button", { name: "选择鸡蛋" }).click();
  await compose(page);
  await expect(page.locator(".compose-results")).toBeVisible();
});

test("the dice button actually changes the plate", async ({ page }) => {
  await openIngredients(page);
  await page.getByRole("button", { name: /随机来点/ }).click();
  await expect(page.locator(".plated-item")).toHaveCount(3);
  const first = (
    await page.locator(".plated-item").evaluateAll((items) =>
      items.map((item) => item.getAttribute("aria-label")),
    )
  )
    .slice()
    .sort()
    .join("|");

  let changed = false;
  for (let attempt = 0; attempt < 6 && !changed; attempt += 1) {
    await page.getByRole("button", { name: /随机来点/ }).click();
    const next = (
      await page.locator(".plated-item").evaluateAll((items) =>
        items.map((item) => item.getAttribute("aria-label")),
      )
    )
      .slice()
      .sort()
      .join("|");
    changed = next !== first;
  }
  expect(changed, "六次重抽后餐盘应至少变化一次").toBe(true);
});

test("keyboard selection, live status, and no horizontal overflow", async ({
  page,
}) => {
  await openIngredients(page);
  const tomato = page.getByRole("button", { name: "选择番茄" });
  await tomato.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "移除番茄" }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "选择鸡蛋" }).click();
  await page.getByRole("button", { name: /合成这盘看看/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".compose-status")).toContainText("找到");
  // Keyboard users must land on the results, not stay at the top of the page.
  await expect(page.locator(".compose-results h2")).toBeFocused();
  await expect
    .poll(async () =>
      page.locator(".compose-results").evaluate(
        (el) => Math.round(el.getBoundingClientRect().top),
      ),
    )
    .toBeLessThan(200);
  await expect(page.locator(".compose-status")).toHaveAttribute(
    "role",
    "status",
  );

  for (const width of [320, 390, 480, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
      `width ${width}`,
    ).toBe(width);
  }
});

test("the expanded shelf exposes all ingredients and seasonal starts compose", async ({
  page,
}) => {
  await openIngredients(page);
  await expect(page.locator(".ingredient-pick")).toHaveCount(14);
  await expect(page.locator(".seasonal-starts")).toBeVisible();
  await expect(
    page.locator(".seasonal-starts .quick-start-list > button"),
  ).toHaveCount(3);
  await expect(page.locator(".season-badge")).toContainText("应季食材");
  await page.locator(".seasonal-starts .quick-start-list > button").first().click();
  await expect(page.locator(".compose-results")).toBeVisible();
  await expect(page.locator(".dish-card h3")).not.toBeEmpty();
});

test("a shared recipe link opens with the dish already composed", async ({
  page,
}) => {
  await page.goto(`${base}/?recipe=tomato-egg-noodles`);
  await expect(page.getByRole("heading", { name: /合成一下/ })).toBeVisible();
  await expect(page.locator(".dish-card h3")).toHaveText("番茄鸡蛋面");
  await expect(page.locator(".plated-item")).toHaveCount(3);
  expect(page.url()).not.toContain("recipe=");
});

test("sharing a dish copies a recipe link when native share is unavailable", async ({
  page,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", {
      value: undefined,
      configurable: true,
    });
  });
  await openIngredients(page);
  await page.locator(".quick-start-list > button").first().click();
  await page.getByRole("button", { name: "分享番茄鸡蛋面" }).click();
  await expect(page.locator(".favorites-notice")).toContainText("已复制");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("?recipe=tomato-egg-noodles");
});

test("a saved dish can be rebuilt on the plate and cooked again", async ({
  page,
}) => {
  await openIngredients(page);
  await page.locator(".quick-start-list > button").first().click();
  await page.locator(".dish-card .dish-favorite").click();
  const saved = page.getByRole("region", { name: "我收藏的菜" });
  await expect(saved).toContainText("番茄鸡蛋面");
  await saved.getByRole("button", { name: "再做番茄鸡蛋面" }).click();
  await expect(page.locator(".plated-item")).toHaveCount(3);
  await expect(page.locator(".dish-card h3")).toHaveText("番茄鸡蛋面");
});

test("verified vendors serving a dish appear with honest navigation", async ({
  page,
}) => {
  const pilot = [
    {
      id: "pilot-noodle-shop",
      name: "东门小馆",
      category: "面食",
      region: "东门夜市",
      price: 15,
      currency: "CNY",
      image: "/images/noodles.jpg",
      description: "现炒浇头，番茄鸡蛋面是招牌。",
      tags: ["现炒", "面食"],
      demo: false,
      locationLabel: "东门夜市 3 号",
      address: "郑州科技学院东门夜市 3 号",
      floor: null,
      window: null,
      distanceMeters: null,
      coordinates: {
        latitude: 34.7,
        longitude: 113.6,
        system: "GCJ02",
        source: "amap_poi",
        accuracyMeters: 20,
      },
      verification: {
        status: "verified",
        source: "2026-11-18 实地核实",
        verifiedAt: "2026-11-18",
        method: "site_visit",
      },
      imageSource: {
        provider: "店内实拍",
        url: "",
        kind: "on-site-photo",
        note: "店主授权",
        license: "作者授权，仅限本项目使用",
        takenAt: "2026-11-18",
      },
      kind: "shop",
      priceMax: null,
      hours: [],
      hoursNote: null,
      locationPrecision: "storefront",
      locationNote: null,
      servesRecipeIds: ["tomato-egg-noodles"],
    },
  ];
  await page.route("**/catalog.json", (route) =>
    route.fulfill({ json: pilot }),
  );
  await page.route("**/api/restaurants", (route) =>
    route.fulfill({ json: { restaurants: pilot } }),
  );
  await openIngredients(page);
  await page.locator(".quick-start-list > button").first().click();
  await expect(page.locator(".dish-vendors-title")).toContainText("附近能吃到");
  await expect(page.locator(".dish-vendor")).toContainText("东门小馆");
  const href = await page.locator(".dish-vendor").getAttribute("href");
  expect(href).toContain("uri.amap.com/navigation");
  expect(href).toContain("mode=walk");
});

test("a recipe theme is visible to both people in the room", async ({
  browser,
}) => {
  const a = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const b = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pa = await a.newPage();
  const pb = await b.newPage();
  try {
    await pa.goto(base);
    await pa.getByRole("button", { name: /食材合成/ }).click();
    await pa.locator(".quick-start-list > button").first().click();
    await pa.getByRole("button", { name: /用这道菜开双人饭局/ }).click();
    await expect(pa.locator(".create-theme")).toContainText("番茄鸡蛋面");
    await pa.getByLabel("怎么称呼你").fill("小安");
    await pa.getByRole("button", { name: /创建我的饭局/ }).click();
    await expect(pa.locator(".room-theme-banner")).toContainText("番茄鸡蛋面");
    const code = (await pa.locator(".room-code").innerText()).trim();
    await pb.goto(`${base}/?room=${code}`);
    await pb.getByLabel("怎么称呼你").fill("小林");
    await pb.getByRole("button", { name: /加入这桌饭局/ }).click();
    await expect(pb.locator(".room-theme-banner")).toContainText("番茄鸡蛋面");
    await expect(pa.locator(".room-theme-banner")).toContainText("番茄鸡蛋面");
  } finally {
    await a.close();
    await b.close();
  }
});

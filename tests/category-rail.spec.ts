import { test, expect } from "@playwright/test";

const base = "http://127.0.0.1:8787";

test("the category rail scrolls with arrows and mouse drag without breaking chip clicks", async ({
  page,
}) => {
  await page.goto(base);
  await page.getByRole("button", { name: "美食图鉴", exact: true }).click();
  const rail = page.locator(".category-scroll");
  await expect(rail).toBeVisible();
  await expect(page.locator(".category-arrow.right")).toBeVisible();
  await expect(page.locator(".category-arrow.left")).toHaveCount(0);

  await page.locator(".category-arrow.right").click();
  await expect
    .poll(() => rail.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(0);
  await expect(page.locator(".category-arrow.left")).toBeVisible();

  const box = (await rail.boundingBox())!;
  await page.mouse.move(box.x + box.width - 50, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 40, box.y + 20, { steps: 10 });
  await page.mouse.up();
  await expect
    .poll(() => rail.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(60);

  const drink = page.locator(".category-scroll .chip", { hasText: "饮品" });
  await drink.click();
  await expect(drink).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".food-tile")).not.toHaveCount(0);
});

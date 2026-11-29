import { chromium } from "@playwright/test";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const file = resolve("docs/design/community-design.html");
const out = resolve("docs/design/shots");
const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1600, height: 1200 },
  deviceScaleFactor: 2,
});
await page.goto(pathToFileURL(file).href);
await page.evaluate(async () => {
  await Promise.all(
    Array.from(document.images)
      .filter((img) => !img.complete)
      .map(
        (img) =>
          new Promise((done) => {
            img.onload = done;
            img.onerror = done;
          }),
      ),
  );
});
await page.waitForTimeout(400);

await page.screenshot({
  path: `${out}/community-board-full.png`,
  fullPage: true,
  scale: "css",
});
const screensBox = await page.locator(".screens-grid").boundingBox();
if (screensBox) {
  await page.screenshot({
    path: `${out}/community-cover.png`,
    fullPage: true,
    scale: "css",
    clip: { x: 0, y: 0, width: 1600, height: screensBox.y + screensBox.height + 18 },
  });
}
await page.locator(".screens-grid").screenshot({
  path: `${out}/community-screens.png`,
});
for (const [name, selector] of [
  ["community-feed.png", '.screen-block:nth-child(1) .phone'],
  ["community-detail.png", '.screen-block:nth-child(2) .phone'],
  ["community-composer.png", '.screen-block:nth-child(3) .phone'],
  ["community-admin.png", ".browser"],
  ["community-governance.png", ".governance"],
]) {
  await page.locator(selector).screenshot({ path: `${out}/${name}` });
}
await browser.close();
console.log("screenshots written to", out);

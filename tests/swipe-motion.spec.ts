import { test, expect } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";

const base = "http://127.0.0.1:8787";
// The Python reference serves /api; the Sites build serves the same routes under
// the Function prefix. Tests address whichever backend is running.
const API = process.env.E2E_BACKEND === "sites" ? "/functions/v1/app/api" : "/api";
async function pair(
  browser: Browser,
  reducedMotion: "reduce" | "no-preference" = "no-preference",
) {
  const contexts: BrowserContext[] = [],
    pages: Page[] = [],
    tokens: string[] = [];
  for (let i = 0; i < 2; i++) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      reducedMotion,
    });
    const page = await context.newPage();
    await page.goto(base);
    await expect(page.getByRole("button", { name: "发起饭局" })).toBeVisible();
    contexts.push(context);
    pages.push(page);
    tokens.push(
      await page.evaluate(() => JSON.parse(localStorage.getItem("te-device")!)),
    );
  }
  async function call(seat: number, path: string, body?: unknown) {
    const response = await contexts[seat].request.fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${tokens[seat]}` },
      data: body,
    });
    expect(response.ok()).toBeTruthy();
    return (await response.json()).room;
  }
  const created = await call(0, `${API}/rooms`, {
    name: "动效验收 A",
    requestId: `motion-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  });
  const path = `${API}/rooms/${created.code}`;
  await call(1, path + "/join", { name: "动效验收 B" });
  const room = await call(0, path + "/start", {
    round: 1,
    filters: { deckSize: 6 },
  });
  for (const page of pages) {
    await page.evaluate(
      (code) =>
        localStorage.setItem(
          "te-session",
          JSON.stringify({ code, endpoint: "" }),
        ),
      created.code,
    );
    await page.reload();
    await expect(page.locator(".swipe-card")).toBeVisible();
  }
  return { contexts, pages, room, read: (seat: number) => call(seat, path) };
}

test("failed submission restores the same card; delayed acknowledgement and double taps do not skip cards", async ({
  browser,
}) => {
  const { contexts, pages, room, read } = await pair(browser);
  const page = pages[0];
  // The app uses /api or the Sites function prefix depending on the build;
  // match the tail so this test verifies the same UI failure in both modes.
  const endpoint = "**/rooms/*/choose";
  let releaseResponse = () => {};
  const responseGate = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });
  try {
    const first = room.restaurants[0].name;
    await page.route(endpoint, (route) => route.abort("failed"), { times: 1 });
    await page.getByRole("button", { name: "想吃这家", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("暂时连不上选餐服务");
    await expect(page.locator(".swipe-card h2")).toHaveText(first);
    expect((await read(0)).me.submitted).toBe(0);
    let requests = 0;
    await page.route(
      endpoint,
      async (route) => {
        requests++;
        const response = await route.fetch(); // The real server accepts this user's vote.
        await responseGate;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    const pollSawVote = page.waitForResponse(
      async (response) =>
        response.url().endsWith(`/rooms/${room.code}`) &&
        response.request().method() === "GET" &&
        (await response.json()).room.me.submitted === 1,
    );
    await page.getByRole("button", { name: "想吃这家", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "想吃这家", exact: true }),
    ).toBeDisabled();
    await page
      .getByRole("button", { name: "想吃这家", exact: true })
      .dispatchEvent("click");
    await pollSawVote;
    expect((await read(0)).me.submitted).toBe(1);
    await expect(page.locator(".compact-count b")).toContainText("1 / 6");
    releaseResponse();
    await expect(page.locator(".compact-count b")).toContainText("2 / 6");
    await expect(page.locator(".swipe-card h2")).toHaveText(
      room.restaurants[1].name,
    );
    expect(requests).toBe(1);
    expect((await read(0)).me.submitted).toBe(1);
    const partner = await read(1);
    expect(partner.me.submitted).toBe(0);
    expect(partner.partner.choices).toBeUndefined();
  } finally {
    releaseResponse();
    for (const context of contexts) await context.close();
  }
});

test("reduced motion keeps both real choices usable and suppresses celebration particles", async ({
  browser,
}) => {
  const { contexts, pages } = await pair(browser, "reduce");
  try {
    for (const page of pages) {
      for (let i = 0; i < 6; i++) {
        await page
          .getByRole("button", { name: "想吃这家", exact: true })
          .click();
        if (i < 5)
          await expect(page.locator(".compact-count b")).toContainText(
            `${i + 2} / 6`,
          );
      }
    }
    await expect(pages[0].locator(".winner-info h2")).toBeVisible();
    await expect(pages[1].locator(".winner-info h2")).toHaveText(
      await pages[0].locator(".winner-info h2").innerText(),
    );
    for (const page of pages)
      await expect(page.locator(".match-confetti-canvas")).toHaveCount(0);
  } finally {
    for (const context of contexts) await context.close();
  }
});

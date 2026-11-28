// Backend-agnostic acceptance vectors (spec §8) run against the Sites state machine
// with an in-memory database. These prove the port keeps the Python invariants.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { application, createRoomService, Problem } from "./routes.mjs";
import { createFakeDatabase } from "./fake-db.mjs";
import { createAiProvider } from "./ai-provider.mjs";
import { createAiService } from "./ai-service.mjs";

const catalog = JSON.parse(readFileSync(new URL("../../../tests/fixtures/catalog.demo.json", import.meta.url), "utf8"));
const token = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
const rid = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
const svc = (cat = catalog) => createRoomService({ db: createFakeDatabase(), catalog: cat });

async function pair(service, filters = { deckSize: 6 }) {
  const a = token(), b = token();
  const room = await service.create(a, "甲", filters, rid());
  await service.join(room.code, b, "乙");
  await service.start(room.code, a, 1, filters);
  return { a, b, code: room.code };
}
async function voteAll(service, code, tk, votes) {
  let room;
  for (let i = 0; i < votes.length; i++) {
    const current = await service.read(code, tk);
    room = await service.choose(code, tk, current.round, current.restaurants[i].id, votes[i]);
  }
  return room;
}
const rejects = async (p, code) => {
  try { await p; } catch (e) { assert.ok(e instanceof Problem, "expected Problem"); assert.equal(e.code, code); return e; }
  assert.fail(`expected ${code}`);
};

test("V1 filters keep every card eligible and cap the deck", async () => {
  const s = svc();
  const p = await pair(s, { maxPrice: 15, region: "校园食堂", categories: ["面食"], deckSize: 24 });
  const r = await s.read(p.code, p.a);
  assert.ok(r.restaurants.length > 0 && r.restaurants.length <= 24);
  for (const x of r.restaurants) {
    assert.ok(x.price <= 15 && x.region === "校园食堂" && x.category === "面食");
  }
});

test("V2 an empty candidate set is actionable and leaves the room waiting", async () => {
  const s = svc();
  const a = token();
  const room = await s.create(a, "甲", { maxPrice: 5, categories: ["火锅"], deckSize: 6 }, rid());
  await s.join(room.code, token(), "乙");
  await rejects(s.start(room.code, a, 1, { maxPrice: 5, categories: ["火锅"], deckSize: 6 }), "NO_CANDIDATES");
  const r = await s.read(room.code, a);
  assert.equal(r.phase, "waiting");
  assert.equal(r.restaurants.length, 0);
});

test("V3 malformed filters are rejected without server errors", async () => {
  const s = svc();
  for (const bad of [
    { maxPrice: true }, { maxPrice: 6.5 }, { deckSize: "6" },
    { region: ["校园食堂"] }, { categories: "面食" }, { categories: ["不存在"] },
  ]) {
    await rejects(s.create(token(), "甲", bad, rid()), "INVALID_REQUEST");
  }
});

test("V4 out-of-order and unknown cards are rejected", async () => {
  const s = svc();
  const { a, code } = await pair(s);
  const r = await s.read(code, a);
  await rejects(s.choose(code, a, 1, r.restaurants[1].id, true), "OUT_OF_ORDER");
  await rejects(s.choose(code, a, 1, "no-such-id", true), "OUT_OF_ORDER");
});

test("V5 repeat ballots are idempotent but cannot be changed", async () => {
  const s = svc();
  const { a, code } = await pair(s);
  const r = await s.read(code, a);
  const first = await s.choose(code, a, 1, r.restaurants[0].id, true);
  const again = await s.choose(code, a, 1, r.restaurants[0].id, true);
  assert.equal(again.me.submitted, first.me.submitted);
  assert.equal(again.revision, first.revision, "idempotent repeat must not bump revision");
  await rejects(s.choose(code, a, 1, r.restaurants[0].id, false), "CHOICE_LOCKED");
});

test("V6 the intersection uses both real vote sets and is chosen once", async () => {
  const s = svc();
  const { a, b, code } = await pair(s);
  const deck = (await s.read(code, a)).restaurants.map((x) => x.id);
  await voteAll(s, code, a, [false, true, false, true, true, false]);
  const rb = await voteAll(s, code, b, [false, false, true, true, true, false]);
  assert.equal(rb.phase, "complete");
  assert.deepEqual([...rb.result.matches].sort(), [deck[3], deck[4]].sort());
  assert.ok(rb.result.matches.includes(rb.result.chosen));
  const ra = await s.read(code, a);
  assert.deepEqual(ra.result, rb.result);
});

test("V7 disjoint ballots complete with an empty result", async () => {
  const s = svc();
  const { a, b, code } = await pair(s);
  await voteAll(s, code, a, [true, false, true, false, true, false]);
  const rb = await voteAll(s, code, b, [false, true, false, true, false, true]);
  assert.equal(rb.phase, "complete");
  assert.deepEqual(rb.result.matches, []);
  assert.equal(rb.result.chosen, null);
});

test("V8 replay needs both people and old rounds are rejected", async () => {
  const s = svc();
  const { a, b, code } = await pair(s);
  await voteAll(s, code, a, [true, true, true, true, true, true]);
  await voteAll(s, code, b, [true, true, true, true, true, true]);
  const one = await s.replay(code, a, 1);
  assert.equal(one.phase, "complete");
  assert.equal(one.me.replayReady, true);
  const both = await s.replay(code, b, 1);
  assert.equal(both.phase, "waiting");
  assert.equal(both.round, 2);
  assert.equal(both.restaurants.length, 0);
  assert.equal(both.result, null);
  await rejects(s.choose(code, a, 1, "whatever", true), "STALE_ROUND");
});

test("V9 a frozen catalog keeps cards stable after the source changes", async () => {
  const db = createFakeDatabase();
  const s1 = createRoomService({ db, catalog });
  const { a, code } = await pair(s1);
  const before = (await s1.read(code, a)).restaurants.map((x) => `${x.id}:${x.name}:${x.price}`);
  const changed = catalog.map((x) => ({ ...x, name: x.name + "·改", price: x.price + 99 }));
  const s2 = createRoomService({ db, catalog: changed });
  const after = (await s2.read(code, a)).restaurants.map((x) => `${x.id}:${x.name}:${x.price}`);
  assert.deepEqual(after, before);
});

test("V10 the partner's individual ballots never leak", async () => {
  const s = svc();
  const { a, b, code } = await pair(s);
  await voteAll(s, code, a, [true, true, true, true, true, true]);
  const view = await s.read(code, b);
  assert.equal(view.partner.submitted, 6);
  assert.deepEqual(Object.keys(view.partner).sort(), ["name", "replayReady", "submitted"]);
  assert.equal(view.result, null);
  assert.deepEqual(view.me.choices, {});
});

test("V11 concurrent joins land exactly one seat; the host cannot join twice", async () => {
  const s = svc();
  const a = token();
  const room = await s.create(a, "房主", { deckSize: 6 }, rid());
  const [r1, r2] = await Promise.allSettled([
    s.join(room.code, token(), "乙"),
    s.join(room.code, token(), "丙"),
  ]);
  const ok = [r1, r2].filter((x) => x.status === "fulfilled");
  const full = [r1, r2].filter((x) => x.status === "rejected" && x.reason?.code === "ROOM_FULL");
  assert.equal(ok.length, 1, "exactly one concurrent guest wins the seat");
  assert.equal(full.length, 1, "the loser sees ROOM_FULL");
  const again = await s.join(room.code, a, "房主");
  assert.equal(again.me.seat, 0);
  assert.equal(again.memberCount, 2);
});

test("V12 expired rooms fail closed", async () => {
  const db = createFakeDatabase();
  const s = createRoomService({ db, catalog });
  const a = token();
  const room = await s.create(a, "甲", { deckSize: 6 }, rid());
  const rows = db.tables.rooms;
  rows[0].expires_at = new Date(0).toISOString();
  await rejects(s.read(room.code, a), "EXPIRED");
  await rejects(s.join(room.code, token(), "乙"), "EXPIRED");
});

test("V13 room theme is validated and shared without changing the deck", async () => {
  const s = svc();
  const a = token(), b = token();
  const theme = { recipeId: "tomato-egg-noodles", name: "番茄鸡蛋面" };
  const room = await s.create(a, "甲", { deckSize: 6 }, rid(), theme);
  assert.deepEqual(room.theme, theme);
  await s.join(room.code, b, "乙");
  assert.deepEqual((await s.read(room.code, b)).theme, theme);
  const started = await s.start(room.code, a, 1, { deckSize: 6 });
  assert.deepEqual(started.theme, theme);
  assert.equal(started.restaurants.length, 6);
  for (const bad of [
    { recipeId: "BAD ID", name: "番茄鸡蛋面" },
    { recipeId: "tomato-egg-noodles", name: "" },
    "theme",
  ]) {
    await rejects(s.create(token(), "甲", { deckSize: 6 }, rid(), bad), "INVALID_REQUEST");
  }
});

const aiToken = "a".repeat(64);
const aiBody = JSON.stringify({ requestId: "01JAZ8M6V8Q2W7E9N4R5T6Y8H0", text: "番茄鸡蛋" });

function aiApp(ai, db = createFakeDatabase()) {
  return application({
    db, catalog: [], campuses: [], campaigns: [],
    ai: ai ?? {
      assertToken(token) { if (token !== "a".repeat(64)) throw new Problem("设备凭证无效，请刷新后重试", 401, "INVALID_TOKEN"); },
      assertRateLimit() {},
      parse: async () => ({ preferences: { ingredientIds: ["tomato"], avoidIngredientIds: [], staple: "any", flavor: "any" }, unsupported: [], summary: "番茄", usage: { remaining: 9, dailyLimit: 10 } }),
    },
  });
}

test("AI route authenticates before reading or parsing the body", async () => {
  let bodyReads = 0;
  let parses = 0;
  const ai = {
    assertToken() { throw new Problem("设备凭证无效，请刷新后重试", 401, "INVALID_TOKEN"); },
    assertRateLimit() {},
    async parse() { parses++; },
  };
  const request = new Request("http://localhost/functions/v1/app/api/ai/preferences/parse", { method: "POST", body: "not-json" });
  request.text = async () => { bodyReads++; return "not-json"; };
  const response = await aiApp(ai)(request, "127.0.0.1");
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "INVALID_TOKEN");
  assert.equal(bodyReads, 0);
  assert.equal(parses, 0);
});

test("AI invalid request boundaries return 400 without provider calls or persisted rows", async () => {
  const cases = [
    ["blank text", "01JAZ8M6V8Q2W7E9N4R5T6Y8H0", " \t\n "],
    ["201 code points", "01JAZ8M6V8Q2W7E9N4R5T6Y8H0", "🍅".repeat(201)],
    ["15-character requestId", "a".repeat(15), "番茄"],
    ["129-character requestId", "a".repeat(129), "番茄"],
    ["requestId ending in newline", "01JAZ8M6V8Q2W7E9N4R5T6Y8H0\n", "番茄"],
    ...["+", "/", "="].map((char) => [`requestId containing ${char}`, "01JAZ8M6V8Q2W7E9N4R5T6Y8H0".slice(0, -1) + char, "番茄"]),
  ];
  for (const [name, id, text] of cases) {
    await test(name, async () => {
      let providerCalls = 0;
      const db = createFakeDatabase();
      const ai = createAiService({ db, provider: { configured: true, enabled: true, parse: async () => { providerCalls++; } } });
      const response = await aiApp(ai, db)(new Request("http://localhost/functions/v1/app/api/ai/preferences/parse", {
        method: "POST", headers: { "x-device-token": aiToken, "content-type": "application/json" },
        body: JSON.stringify({ requestId: id, text }),
      }), "127.0.0.1");
      assert.equal(response.status, 400);
      assert.equal((await response.json()).code, "INVALID_REQUEST");
      assert.equal(providerCalls, 0);
      assert.deepEqual(db.tables.ai_parse_requests, []);
      assert.deepEqual(db.tables.ai_usage_daily, []);
    });
  }
});

test("AI valid codepoint and requestId boundaries pass HTTP validation", async () => {
  for (const [id, text] of [["a".repeat(16), "🍅"], ["a".repeat(128), "🍅".repeat(200)]]) {
    let providerText;
    const db = createFakeDatabase();
    const ai = createAiService({ db, provider: {
      configured: true, enabled: true,
      parse: async (value) => {
        providerText = value;
        return { preferences: { ingredientIds: ["tomato"], avoidIngredientIds: [], staple: "any", flavor: "any" }, unsupported: [], usage: {} };
      },
    } });
    const response = await aiApp(ai, db)(new Request("http://localhost/functions/v1/app/api/ai/preferences/parse", {
      method: "POST", headers: { "x-device-token": aiToken, "content-type": "application/json" },
      body: JSON.stringify({ requestId: id, text }),
    }), "127.0.0.1");
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.requestId, id);
    assert.deepEqual(Object.keys(data.preferences).sort(), ["avoidIngredientIds", "flavor", "ingredientIds", "staple"]);
    assert.equal(providerText, text);
    assert.equal(db.tables.ai_parse_requests.length, 1);
  }
});

test("global AI_ENABLED=0 blocks new and cached HTTP parses with AI_DISABLED", async () => {
  const db = createFakeDatabase();
  let fetches = 0;
  const enabledProvider = createAiProvider({ AI_ENABLED: "1", AI_API_KEY: "test-secret", AI_BASE_URL: "https://provider.example/v1", AI_MODEL: "test-model" }, async () => {
    fetches++;
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ ingredientIds: ["tomato"], avoidIngredientIds: [], staple: "any", flavor: "any", unsupported: [] }) } }] }));
  });
  const enabled = createAiService({ db, provider: enabledProvider });
  const app = aiApp(enabled, db);
  const send = () => app(new Request("http://localhost/functions/v1/app/api/ai/preferences/parse", {
    method: "POST", headers: { "x-device-token": aiToken, "content-type": "application/json" }, body: aiBody,
  }), "127.0.0.1");
  assert.equal((await send()).status, 200);
  const before = JSON.stringify(db.tables);
  const disabledProvider = createAiProvider({ AI_ENABLED: "0", AI_API_KEY: "test-secret", AI_BASE_URL: "https://provider.example/v1", AI_MODEL: "test-model" }, async () => { fetches++; });
  const disabled = createAiService({ db, provider: disabledProvider });
  const response = await aiApp(disabled, db)(new Request("http://localhost/functions/v1/app/api/ai/preferences/parse", {
    method: "POST", headers: { "x-device-token": aiToken, "content-type": "application/json" }, body: aiBody,
  }), "127.0.0.1");
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "AI_DISABLED");
  assert.equal(fetches, 1);
  assert.equal(JSON.stringify(db.tables), before);
});

test("provider request and HTTP errors expose only text and safe codes, never secrets or raw rows", async () => {
  const db = createFakeDatabase();
  const logs = [];
  const secrets = ["private-request", "url-user", "url-password", "raw-provider-body-secret", aiToken, "127.0.0.1"];
  let requestBody;
  let fail = false;
  const provider = createAiProvider({
    AI_ENABLED: "1", AI_API_KEY: "test-secret", AI_BASE_URL: "https://provider.example/v1", AI_MODEL: "test-model",
  }, async (url, init) => {
    requestBody = JSON.parse(init.body);
    if (fail) return new Response("raw-provider-body-secret url-user url-password", { status: 500 });
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ ingredientIds: ["tomato"], avoidIngredientIds: [], staple: "any", flavor: "any", unsupported: [] }) } }] }));
  });
  const ai = createAiService({ db, provider, log: (...args) => logs.push(args) });
  const app = aiApp(ai, db);
  const send = (requestId) => app(new Request("http://localhost/functions/v1/app/api/ai/preferences/parse", {
    method: "POST", headers: { "x-device-token": aiToken, "content-type": "application/json" },
    body: JSON.stringify({ requestId, text: "番茄 private-request" }),
  }), "127.0.0.1");
  assert.equal((await send("01JAZ8M6V8Q2W7E9N4R5T6Y8H0")).status, 200);
  assert.deepEqual(Object.keys(requestBody).sort(), ["max_tokens", "messages", "model", "response_format", "temperature"]);
  assert.deepEqual(requestBody.messages[1], { role: "user", content: JSON.stringify({ text: "番茄 private-request" }) });
  assert.deepEqual(JSON.parse(requestBody.messages[1].content), { text: "番茄 private-request" });
  for (const secret of secrets.slice(1)) assert.equal(JSON.stringify(requestBody).includes(secret), false, secret);
  fail = true;
  const response = await send("01JAZ8M6V8Q2W7E9N4R5T6Y8H1");
  assert.equal(response.status, 502);
  const data = await response.json();
  assert.equal(data.code, "AI_PROVIDER_ERROR");
  for (const secret of secrets) {
    assert.equal(JSON.stringify(data).includes(secret), false, secret);
    assert.equal(JSON.stringify(logs).includes(secret), false, secret);
    assert.equal(JSON.stringify(db.tables).includes(secret), false, secret);
  }
  assert.deepEqual(db.tables.ai_parse_requests[1].response, { errorCode: "AI_PROVIDER_ERROR" });
});

test("AI route returns the service response and request id", async () => {
  const response = await aiApp()(new Request("http://localhost/functions/v1/app/api/ai/preferences/parse", {
    method: "POST", headers: { "x-device-token": aiToken, "content-type": "application/json" }, body: aiBody,
  }), "127.0.0.1");
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.ok, true);
  assert.equal(data.requestId, "01JAZ8M6V8Q2W7E9N4R5T6Y8H0");
});

test("AI route applies the service IP limit once and preserves retry headers", async () => {
  let limitedChecks = 0;
  const ai = {
    assertToken() {},
    assertRateLimit() { limitedChecks++; },
    async parse() {
      const error = new Problem("今天的 AI 解析次数用完啦，明天再来吧", 429, "AI_DAILY_LIMIT");
      error.retryAfter = 43200;
      throw error;
    },
  };
  const response = await aiApp(ai)(new Request("http://localhost/functions/v1/app/api/ai/preferences/parse", {
    method: "POST", headers: { "x-device-token": aiToken, "content-type": "application/json" }, body: aiBody,
  }), "127.0.0.1");
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "43200");
  const data = await response.json();
  assert.equal(data.code, "AI_DAILY_LIMIT");
  assert.equal(data.requestId, JSON.parse(aiBody).requestId);
  assert.equal(limitedChecks, 0);
});

test("AI route maps malformed JSON and oversized bodies to INVALID_REQUEST", async () => {
  for (const invalidBody of ["not-json", "x".repeat(4097)]) {
    const response = await aiApp()(new Request("http://localhost/functions/v1/app/api/ai/preferences/parse", {
      method: "POST", headers: { "x-device-token": aiToken, "content-type": "application/json" }, body: invalidBody,
    }), "127.0.0.1");
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "INVALID_REQUEST");
  }
});
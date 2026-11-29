import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createAiService } from "./ai-service.mjs";
import { createFakeDatabase, serialise } from "./fake-db.mjs";
import { Problem } from "./routes.mjs";

const token = "a".repeat(64);
const requestId = "01JAZ8M6V8Q2W7E9N4R5T6Y8H0";
const output = { ingredientIds: ["tomato", "egg"], avoidIngredientIds: ["beef"], staple: "any", flavor: "light" };
const envSecret = "test-secret";
const vectors = JSON.parse(readFileSync(new URL("../../../tests/fixtures/ai-contract-vectors.json", import.meta.url), "utf8"));
const PREFERENCE_KEYS = ["ingredientIds", "avoidIngredientIds", "staple", "flavor"];
const providerResult = (modelOutput) => {
  const preferences = { ...modelOutput };
  delete preferences.unsupported;
  return { preferences, unsupported: modelOutput.unsupported, usage: {} };
};
const MINUTE = 60_000;
const DAY = 86_400_000;

function setup(overrides = {}) {
  const db = overrides.db ?? createFakeDatabase();
  let clock = overrides.start ?? Date.parse("2026-11-28T04:00:00Z");
  let calls = 0;
  const provider = {
    configured: true,
    enabled: true,
    parse: async () => {
      calls++;
      return { preferences: output, unsupported: [], usage: { totalTokens: 1 } };
    },
    ...overrides.provider,
  };
  const logs = [];
  const service = createAiService({
    db,
    provider,
    now: overrides.now ?? (() => clock),
    log: overrides.log ?? ((...args) => logs.push(args)),
    dailyLimit: 2,
    globalDailyLimit: 3,
    ipPerMinute: 5,
    ...overrides.service,
  });
  return { db, service, calls: () => calls, logs, advance: (ms) => { clock += ms; } };
}

function serialisedDatabase() {
  const raw = createFakeDatabase();
  const run = serialise();
  return {
    tables: raw.tables,
    from(table) {
      const query = raw.from(table);
      const exec = query.exec.bind(query);
      query.exec = () => run(exec);
      return query;
    },
  };
}

async function until(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail("condition was not reached");
}

async function rejects(promise, code) {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof Problem, `expected Problem, got ${error?.constructor?.name}`);
    assert.equal(error.code, code);
    return error;
  }
  assert.fail(`expected ${code}`);
}

test("a successful insert without select is not mistaken for an active duplicate", async () => {
  const { service, calls } = setup({ now: () => Date.now(), service: { joinWindowMs: 30 } });
  const result = await service.parse(token, requestId, "番茄", "127.0.0.1");
  assert.equal(result.requestId, requestId);
  assert.equal(calls(), 1);
});

test("service passes the stable request id to the provider session", async () => {
  let sessionId;
  const { service } = setup({ provider: { parse: async (_text, _signal, value) => {
    sessionId = value;
    return { preferences: output, unsupported: [], usage: {} };
  } } });
  await service.parse(token, requestId, "番茄", "127.0.0.1");
  assert.equal(sessionId, requestId);
});

test("same request id and normalized text calls provider once and returns cache", async () => {
  const { service, calls } = setup({ service: { dailyLimit: 1 } });
  const first = await service.parse(token, requestId, "番茄鸡蛋", "127.0.0.1");
  const second = await service.parse(token, requestId, " 番茄鸡蛋 ", "127.0.0.1");
  assert.equal(calls(), 1);
  assert.deepEqual(second, first);
  assert.deepEqual(first.preferences, output);
  assert.deepEqual(first.usage, { remaining: 0, dailyLimit: 1 });
});

test("NFC-equivalent text shares an idempotency hash", async () => {
  const { service, calls } = setup();
  await service.parse(token, requestId, "cafe\u0301", "127.0.0.1");
  await service.parse(token, requestId, " café ", "127.0.0.1");
  assert.equal(calls(), 1);
});

test("same request id with different text conflicts without another call", async () => {
  const { service, calls } = setup();
  await service.parse(token, requestId, "番茄鸡蛋", "127.0.0.1");
  await rejects(service.parse(token, requestId, "牛肉", "127.0.0.1"), "AI_REQUEST_CONFLICT");
  assert.equal(calls(), 1);
});

test("device and global daily limits are enforced and provider failure refunds", async () => {
  const limited = setup();
  await limited.service.parse(token, requestId, "番茄", "127.0.0.1");
  await limited.service.parse(token, "01JAZ8M6V8Q2W7E9N4R5T6Y8H1", "鸡蛋", "127.0.0.1");
  await rejects(limited.service.parse(token, "01JAZ8M6V8Q2W7E9N4R5T6Y8H2", "牛肉", "127.0.0.1"), "AI_DAILY_LIMIT");
  assert.equal(limited.db.tables.ai_usage_daily.find((r) => r.subject_hash === "__global__").used, 2);

  const failing = setup({ provider: { parse: async () => { const e = new Error("secret"); e.code = "AI_PROVIDER_ERROR"; throw e; } } });
  await rejects(failing.service.parse(token, requestId, "番茄", "127.0.0.1"), "AI_PROVIDER_ERROR");
  assert.ok(failing.db.tables.ai_usage_daily.every((row) => row.used === 0));
  assert.deepEqual(failing.db.tables.ai_parse_requests[0].response, { errorCode: "AI_PROVIDER_ERROR" });
});

test("fresh and cached device daily-limit errors include seconds until Shanghai midnight", async () => {
  const { service, db, calls } = setup({ service: { dailyLimit: 2 } });
  db.tables.ai_usage_daily.push({ subject_hash: (await service.assertToken(token)), usage_date: "2026-11-28", used: 2, updated_at: new Date().toISOString() });
  for (let attempt = 0; attempt < 2; attempt++) {
    const error = await rejects(service.parse(token, requestId, "番茄", "127.0.0.1"), "AI_DAILY_LIMIT");
    assert.equal(error.retryAfter, 43200);
    assert.equal(error["Retry-After"], "43200");
  }
  assert.equal(calls(), 0);
  assert.equal(db.tables.ai_usage_daily.length, 1);
});

test("fresh global daily-limit error includes seconds until Shanghai midnight", async () => {
  const { service, db, calls } = setup({ service: { globalDailyLimit: 3 } });
  db.tables.ai_usage_daily.push({ subject_hash: "__global__", usage_date: "2026-11-28", used: 3, updated_at: new Date().toISOString() });
  const error = await rejects(service.parse(token, requestId, "番茄", "127.0.0.1"), "AI_DAILY_LIMIT");
  assert.equal(error.retryAfter, 43200);
  assert.equal(error["Retry-After"], "43200");
  assert.equal(calls(), 0);
  assert.equal(db.tables.ai_usage_daily.find((row) => row.subject_hash !== "__global__").used, 0);
});

test("failed provider retry with a new requestId succeeds after refund", async () => {
  let fail = true;
  const { service, db } = setup({ provider: { parse: async () => {
    if (fail) throw new Error("network secret");
    return { preferences: output, unsupported: [], usage: {} };
  } } });
  await rejects(service.parse(token, requestId, "番茄", "127.0.0.1"), "AI_PROVIDER_ERROR");
  fail = false;
  const result = await service.parse(token, "01JAZ8M6V8Q2W7E9N4R5T6Y8H1", "番茄", "127.0.0.1");
  assert.equal(result.usage.remaining, 1);
  assert.ok(db.tables.ai_usage_daily.every((row) => row.used === 1));
});

test("timeout refunds both claims and sanitizes unexpected provider errors", async () => {
  for (const failure of [Object.assign(new Error("secret"), { code: "AI_TIMEOUT" }), new Error("api-key secret")]) {
    const { service, db } = setup({ provider: { parse: async () => { throw failure; } } });
    const error = await rejects(service.parse(token, requestId, "番茄", "127.0.0.1"), failure.code === "AI_TIMEOUT" ? "AI_TIMEOUT" : "AI_PROVIDER_ERROR");
    assert.doesNotMatch(error.message, /secret|api-key/);
    assert.ok(db.tables.ai_usage_daily.every((row) => row.used === 0));
    assert.deepEqual(db.tables.ai_parse_requests[0].response, { errorCode: error.code });
  }
});

test("invalid output and no preferences consume quota and cache only error codes", async () => {
  for (const [result, code] of [
    [{ preferences: { ...output, summary: "model prose" }, unsupported: [], usage: {} }, "AI_INVALID_RESPONSE"],
    [{ preferences: { ingredientIds: [], avoidIngredientIds: [], staple: "any", flavor: "any" }, unsupported: [], usage: {} }, "AI_NO_PREFERENCES"],
    [{ preferences: { ...output, unsupported: [] }, unsupported: [], usage: {} }, "AI_INVALID_RESPONSE"],
  ]) {
    let providerCalls = 0;
    const { service, db } = setup({ provider: { parse: async () => { providerCalls++; return result; } } });
    await rejects(service.parse(token, requestId, "番茄", "127.0.0.1"), code);
    await rejects(service.parse(token, requestId, "番茄", "127.0.0.1"), code);
    assert.equal(providerCalls, 1);
    assert.ok(db.tables.ai_usage_daily.every((row) => row.used === 1));
    assert.deepEqual(db.tables.ai_parse_requests[0].response, { errorCode: code });
  }
});

test("cached response recomputes remaining without another provider call", async () => {
  const { service, calls } = setup();
  const first = await service.parse(token, requestId, "番茄", "127.0.0.1");
  assert.equal(first.usage.remaining, 1);
  await service.parse(token, "01JAZ8M6V8Q2W7E9N4R5T6Y8H1", "鸡蛋", "127.0.0.2");
  const cached = await service.parse(token, requestId, "番茄", "127.0.0.1");
  assert.equal(cached.usage.remaining, 0);
  assert.equal(calls(), 2);
});

test("concurrent duplicate waits for the active request and reuses its result", async () => {
  let release;
  let providerCalls = 0;
  const gate = new Promise((resolve) => { release = resolve; });
  const { service, db } = setup({ provider: { parse: async () => {
    providerCalls++;
    await gate;
    return { preferences: output, unsupported: [], usage: {} };
  } } });
  const first = service.parse(token, requestId, "番茄", "127.0.0.1");
  await until(() => db.tables.ai_usage_daily.length === 2);
  const duplicate = service.parse(token, requestId, "番茄", "127.0.0.1");
  setTimeout(release, 150);
  const [firstResult, duplicateResult] = await Promise.all([first, duplicate]);
  assert.deepEqual(duplicateResult, firstResult);
  assert.equal(providerCalls, 1);
  assert.equal(db.tables.ai_parse_requests[0].status, "complete");
  assert.equal(db.tables.ai_usage_daily.find((row) => row.subject_hash === "__global__").used, 1);
});

test("concurrent duplicate replays a failed result without another provider call", async () => {
  let release;
  let providerCalls = 0;
  const gate = new Promise((resolve) => { release = resolve; });
  const { service, db } = setup({ provider: { parse: async () => {
    providerCalls++;
    await gate;
    return { preferences: { ingredientIds: [], avoidIngredientIds: [], staple: "any", flavor: "any" }, unsupported: [], usage: {} };
  } } });
  const first = service.parse(token, requestId, "番茄", "127.0.0.1");
  await until(() => db.tables.ai_usage_daily.length === 2);
  const duplicate = service.parse(token, requestId, "番茄", "127.0.0.1");
  const outcomes = Promise.allSettled([first, duplicate]);
  setTimeout(release, 50);
  const results = await outcomes;
  assert.ok(results.every((result) => result.status === "rejected" && result.reason.code === "AI_NO_PREFERENCES"));
  assert.equal(providerCalls, 1);
  assert.ok(db.tables.ai_usage_daily.every((row) => row.used === 1));
});

test("duplicate is rejected after the configured join window", async () => {
  let release;
  let providerCalls = 0;
  const gate = new Promise((resolve) => { release = resolve; });
  const { service } = setup({ now: () => Date.now(), service: { joinWindowMs: 30 }, provider: { parse: async () => {
    providerCalls++;
    await gate;
    return { preferences: output, unsupported: [], usage: {} };
  } } });
  const first = service.parse(token, requestId, "番茄", "127.0.0.1");
  await until(() => providerCalls === 1);
  const started = Date.now();
  await rejects(service.parse(token, requestId, "番茄", "127.0.0.1"), "AI_REQUEST_IN_PROGRESS");
  assert.ok(Date.now() - started >= 20);
  release();
  await first;
  assert.equal(providerCalls, 1);
});

test("concurrent duplicate uses the new Shanghai quota date after midnight", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { service, db, advance } = setup({
    start: Date.parse("2026-11-28T15:59:59Z"),
    service: { dailyLimit: 1 },
    provider: { parse: async () => { await gate; return { preferences: output, unsupported: [], usage: {} }; } },
  });
  const first = service.parse(token, requestId, "番茄", "127.0.0.1");
  await until(() => db.tables.ai_usage_daily.length === 2);
  const duplicate = service.parse(token, requestId, "番茄", "127.0.0.1");
  setTimeout(() => { advance(1_000); release(); }, 50);
  const [firstResult, duplicateResult] = await Promise.all([first, duplicate]);
  assert.equal(firstResult.usage.remaining, 1);
  assert.equal(duplicateResult.usage.remaining, 1);
  assert.deepEqual(db.tables.ai_usage_daily.map((row) => row.usage_date), ["2026-11-28", "2026-11-28"]);
});

test("expired lease takeover after midnight claims the new Shanghai quota date", async () => {
  let releaseFirst;
  let releaseSecond;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  const secondGate = new Promise((resolve) => { releaseSecond = resolve; });
  let providerCalls = 0;
  const { service, db, advance } = setup({
    start: Date.parse("2026-11-28T15:59:59Z"),
    service: { dailyLimit: 1, joinWindowMs: 1_000 },
    provider: { parse: async () => {
      providerCalls++;
      await (providerCalls === 1 ? firstGate : secondGate);
      return { preferences: output, unsupported: [], usage: {} };
    } },
  });
  const first = service.parse(token, requestId, "番茄", "127.0.0.1");
  await until(() => db.tables.ai_usage_daily.length === 2);
  const duplicate = service.parse(token, requestId, "番茄", "127.0.0.1");
  setTimeout(() => advance(2 * MINUTE + 1), 20);
  setTimeout(() => { releaseFirst(); releaseSecond(); }, 150);
  const [firstResult, duplicateResult] = await Promise.all([first, duplicate]);
  assert.equal(firstResult.usage.remaining, 0);
  assert.equal(duplicateResult.usage.remaining, 0);
  assert.equal(providerCalls, 2);
  assert.deepEqual(
    db.tables.ai_usage_daily.map((row) => [row.usage_date, row.used]),
    [["2026-11-28", 1], ["2026-11-28", 1], ["2026-11-29", 1], ["2026-11-29", 1]],
  );
  assert.equal(db.tables.ai_parse_requests[0].status, "complete");
});

test("midnight between device and global claims uses each claim's current date", async () => {
  let clock = Date.parse("2026-11-28T15:59:59Z");
  const raw = createFakeDatabase();
  raw.tables.ai_usage_daily.push({ subject_hash: "__global__", usage_date: "2026-11-28", used: 3, updated_at: new Date(clock).toISOString() });
  const db = {
    tables: raw.tables,
    from(table) {
      const query = raw.from(table);
      if (table === "ai_usage_daily") {
        const exec = query.exec.bind(query);
        query.exec = () => {
          const result = exec();
          const deviceUpdate = query.mode === "update" && query.filters.some(([key, , value]) => key === "subject_hash" && value !== "__global__");
          if (deviceUpdate) clock = Date.parse("2026-11-28T16:00:01Z");
          return result;
        };
      }
      return query;
    },
  };
  const { service, calls } = setup({ db, now: () => clock, service: { globalDailyLimit: 3 } });
  const result = await service.parse(token, requestId, "番茄", "127.0.0.1");
  assert.equal(result.usage.remaining, 2);
  assert.equal(calls(), 1);
  assert.deepEqual(
    db.tables.ai_usage_daily.map((row) => [row.subject_hash === "__global__" ? "global" : "device", row.usage_date, row.used]),
    [["global", "2026-11-28", 3], ["device", "2026-11-28", 1], ["global", "2026-11-29", 1]],
  );
});

test("multiple waiters reuse a takeover result and the stale owner cannot overwrite it", async () => {
  let releaseFirst;
  let releaseTakeover;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  const takeoverGate = new Promise((resolve) => { releaseTakeover = resolve; });
  const takeoverOutput = { ...output, ingredientIds: ["potato"] };
  let providerCalls = 0;
  const { service, db } = setup({ now: () => Date.now(), service: { joinWindowMs: 500 }, provider: { parse: async () => {
    providerCalls++;
    await (providerCalls === 1 ? firstGate : takeoverGate);
    return { preferences: providerCalls === 1 ? output : takeoverOutput, unsupported: [], usage: {} };
  } } });
  const first = service.parse(token, requestId, "番茄", "127.0.0.1");
  await until(() => db.tables.ai_usage_daily.length === 2);
  db.tables.ai_parse_requests[0].expires_at = new Date(Date.parse(db.tables.ai_parse_requests[0].created_at) + 50).toISOString();
  const second = service.parse(token, requestId, "番茄", "127.0.0.1");
  const third = service.parse(token, requestId, "番茄", "127.0.0.1");
  const outcomes = Promise.allSettled([first, second, third]);
  setTimeout(releaseTakeover, 150);
  setTimeout(releaseFirst, 250);
  const results = await outcomes;
  assert.ok(results.every((result) => result.status === "fulfilled"));
  assert.equal(providerCalls, 2);
  assert.deepEqual(results[1].value.preferences, takeoverOutput);
  assert.deepEqual(results[2].value.preferences, takeoverOutput);
  assert.deepEqual(db.tables.ai_parse_requests[0].response.preferences, takeoverOutput);
});

test("a lease is taken over at the exact expiry boundary", async () => {
  let releaseFirst;
  let releaseTakeover;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  const takeoverGate = new Promise((resolve) => { releaseTakeover = resolve; });
  let providerCalls = 0;
  const { service, db, advance } = setup({ service: { joinWindowMs: 0 }, provider: { parse: async () => {
    providerCalls++;
    await (providerCalls === 1 ? firstGate : takeoverGate);
    return { preferences: output, unsupported: [], usage: {} };
  } } });
  const first = service.parse(token, requestId, "番茄", "127.0.0.1");
  await until(() => db.tables.ai_usage_daily.length === 2);
  advance(2 * MINUTE);
  const takeover = service.parse(token, requestId, "番茄", "127.0.0.1");
  const outcomes = Promise.allSettled([first, takeover]);
  setTimeout(() => { releaseFirst(); releaseTakeover(); }, 100);
  const results = await outcomes;
  assert.ok(results.every((result) => result.status === "fulfilled"));
  assert.equal(providerCalls, 2);
  assert.equal(db.tables.ai_parse_requests[0].status, "complete");
});

test("lease expiry during the join window is taken over with the current clock", async () => {
  let release;
  let providerCalls = 0;
  const gate = new Promise((resolve) => { release = resolve; });
  const { service, db, advance } = setup({ service: { joinWindowMs: 1_000 }, provider: { parse: async () => {
    providerCalls++;
    await gate;
    return { preferences: output, unsupported: [], usage: {} };
  } } });
  const first = service.parse(token, requestId, "番茄", "127.0.0.1");
  await until(() => db.tables.ai_usage_daily.length === 2);
  const duplicate = service.parse(token, requestId, "番茄", "127.0.0.1");
  setTimeout(() => advance(2 * MINUTE + 1), 20);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(providerCalls, 2);
  assert.equal(db.tables.ai_parse_requests.length, 1);
  assert.equal(Date.parse(db.tables.ai_parse_requests[0].expires_at), Date.parse("2026-11-28T04:04:00.001Z"));
  release();
  await Promise.all([first, duplicate]);
  assert.equal(db.tables.ai_parse_requests[0].status, "complete");
});

test("active processing is rejected after the join window and expired lease can be taken over", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { service, db, advance } = setup({ service: { joinWindowMs: 0 }, provider: { parse: async () => { await gate; return { preferences: output, unsupported: [], usage: {} }; } } });
  const first = service.parse(token, requestId, "番茄", "127.0.0.1");
  await until(() => db.tables.ai_usage_daily.length === 2);
  await rejects(service.parse(token, requestId, "番茄", "127.0.0.1"), "AI_REQUEST_IN_PROGRESS");
  advance(2 * MINUTE + 1);
  const takeover = service.parse(token, requestId, "番茄", "127.0.0.1");
  await until(() => db.tables.ai_usage_daily.every((row) => row.used === 2));
  assert.equal(db.tables.ai_parse_requests.length, 1);
  assert.equal(db.tables.ai_parse_requests[0].status, "processing");
  release();
  await Promise.all([first, takeover]);
  assert.equal(db.tables.ai_parse_requests[0].status, "complete");
  assert.equal(db.tables.ai_usage_daily.find((r) => r.subject_hash === "__global__").used, 2);
});

test("expired complete cache parses again with a new lease and quota claim", async () => {
  const { service, calls, advance, db } = setup();
  await service.parse(token, requestId, "番茄", "127.0.0.1");
  advance(DAY + 1);
  await service.parse(token, requestId, "番茄", "127.0.0.1");
  assert.equal(calls(), 2);
  assert.equal(db.tables.ai_usage_daily.filter((r) => r.subject_hash === "__global__").reduce((sum, row) => sum + row.used, 0), 2);
});

test("serialised concurrent claims never exceed device or global limits", async () => {
  const db = serialisedDatabase();
  const { service } = setup({ db, service: { dailyLimit: 2, globalDailyLimit: 3, ipPerMinute: 50 } });
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) =>
    service.parse(token, `01JAZ8M6V8Q2W7E9N4R5T6Y8H${i.toString(16).toUpperCase()}`, `食材${i}`, "127.0.0.1")));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 2);
  assert.ok(results.filter((r) => r.status === "rejected").every((r) => r.reason.code === "AI_DAILY_LIMIT"));

  const globalDb = serialisedDatabase();
  const global = setup({ db: globalDb, service: { dailyLimit: 10, globalDailyLimit: 3, ipPerMinute: 50 } });
  const globalResults = await Promise.allSettled(Array.from({ length: 6 }, (_, i) =>
    global.service.parse(String.fromCharCode(97 + i).repeat(64), `01JAZ8M6V8Q2W7E9N4R5T6Y8H${i.toString(16).toUpperCase()}`, `食材${i}`, "127.0.0.1")));
  assert.equal(globalResults.filter((r) => r.status === "fulfilled").length, 3);
  assert.equal(globalDb.tables.ai_usage_daily.find((r) => r.subject_hash === "__global__").used, 3);
});

test("failed global claim compensates the device claim", async () => {
  const { service, db } = setup({ service: { globalDailyLimit: 1 } });
  db.tables.ai_usage_daily.push({ subject_hash: "__global__", usage_date: "2026-11-28", used: 1, updated_at: new Date().toISOString() });
  await rejects(service.parse(token, requestId, "番茄", "127.0.0.1"), "AI_DAILY_LIMIT");
  assert.equal(db.tables.ai_usage_daily.find((r) => r.subject_hash !== "__global__").used, 0);
});

test("global claim database failure preserves unconfirmed global usage and compensates only the device", async () => {
  const raw = createFakeDatabase();
  raw.tables.ai_usage_daily.push({ subject_hash: "__global__", usage_date: "2026-11-28", used: 1, updated_at: new Date().toISOString() });
  const db = {
    tables: raw.tables,
    from(table) {
      const query = raw.from(table);
      if (table === "ai_usage_daily") {
        const exec = query.exec.bind(query);
        query.exec = () => {
          if (query.mode === "insertIfAbsent" && query.payload.subject_hash === "__global__") return { error: { message: "secret" } };
          return exec();
        };
      }
      return query;
    },
  };
  const { service, calls } = setup({ db });
  await rejects(service.parse(token, requestId, "番茄", "127.0.0.1"), "AI_PROVIDER_ERROR");
  assert.equal(calls(), 0);
  assert.equal(db.tables.ai_usage_daily.find((row) => row.subject_hash === "__global__").used, 1);
  assert.equal(db.tables.ai_usage_daily.find((row) => row.subject_hash !== "__global__").used, 0);
});

test("token, disabled, unconfigured and invalid request checks persist nothing", async () => {
  const invalid = setup();
  await rejects(invalid.service.assertToken("a".repeat(39)), "INVALID_TOKEN");
  await rejects(invalid.service.assertToken("a".repeat(129)), "INVALID_TOKEN");
  await rejects(invalid.service.parse("a".repeat(39), requestId, "番茄", "127.0.0.1"), "INVALID_TOKEN");
  const disabled = setup({ provider: { enabled: false, configured: false } });
  await rejects(disabled.service.parse(token, requestId, "番茄", "127.0.0.1"), "AI_DISABLED");
  const unconfigured = setup({ provider: { configured: false } });
  await rejects(unconfigured.service.parse(token, requestId, "番茄", "127.0.0.1"), "AI_NOT_CONFIGURED");
  const badRequest = setup();
  for (const [id, text] of [[requestId, " "], ["short", "番茄"], [requestId, "a".repeat(201)]]) {
    await rejects(badRequest.service.parse(token, id, text, "127.0.0.1"), "INVALID_REQUEST");
  }
  assert.deepEqual(invalid.db.tables.ai_parse_requests, []);
  assert.deepEqual(disabled.db.tables.ai_parse_requests, []);
  assert.deepEqual(unconfigured.db.tables.ai_parse_requests, []);
  assert.deepEqual(badRequest.db.tables.ai_parse_requests, []);
});

test("IP fixed-window limit includes Retry-After and resets", async () => {
  const { service, advance, calls } = setup({ service: { ipPerMinute: 1 } });
  await service.assertRateLimit("127.0.0.1");
  const error = await rejects(service.assertRateLimit("127.0.0.1"), "AI_RATE_LIMITED");
  assert.equal(error.retryAfter, 60);
  assert.equal(error["Retry-After"], "60");
  assert.equal(calls(), 0);
  advance(MINUTE);
  await service.assertRateLimit("127.0.0.1");
});

test("parse applies IP limiting and quota uses Asia/Shanghai dates", async () => {
  const { service, advance, db, calls } = setup({ service: { ipPerMinute: 1 } });
  await service.parse(token, requestId, "番茄", "127.0.0.1");
  const usage = () => db.tables.ai_usage_daily.map((row) => row.used);
  assert.deepEqual(usage(), [1, 1]);
  const limited = await rejects(service.parse(token, "01JAZ8M6V8Q2W7E9N4R5T6Y8H2", "牛肉", "127.0.0.1"), "AI_RATE_LIMITED");
  assert.equal(limited.retryAfter, 60);
  assert.equal(calls(), 1);
  assert.deepEqual(usage(), [1, 1]);
  advance(MINUTE);
  advance(16 * 60 * MINUTE);
  await service.parse(token, "01JAZ8M6V8Q2W7E9N4R5T6Y8H1", "鸡蛋", "127.0.0.1");
  const dates = db.tables.ai_usage_daily.filter((r) => r.subject_hash !== "__global__").map((r) => r.usage_date);
  assert.deepEqual(dates.sort(), ["2026-11-28", "2026-11-29"]);
});

test("raw text, tokens, IPs and provider content never persist", async () => {
  const { service, db } = setup();
  await service.parse(token, requestId, "番茄鸡蛋 test-secret", "127.0.0.1");
  const serialized = JSON.stringify(db.tables);
  for (const secret of ["番茄鸡蛋", "test-secret", token, "127.0.0.1"]) assert.equal(serialized.includes(secret), false);
  assert.match(db.tables.ai_parse_requests[0].subject_hash, /^[a-f0-9]{64}$/);
  assert.match(db.tables.ai_parse_requests[0].request_hash, /^[a-f0-9]{64}$/);
});

test("success cache write failure returns success and logs safe metadata", async () => {
  const raw = createFakeDatabase();
  const db = {
    tables: raw.tables,
    from(table) {
      const query = raw.from(table);
      if (table === "ai_parse_requests") {
        const exec = query.exec.bind(query);
        query.exec = () => {
          if (query.mode === "update" && query.payload.status === "complete") return { error: { message: "raw secret" } };
          return exec();
        };
      }
      return query;
    },
  };
  const { service, logs } = setup({ db });
  const result = await service.parse(token, requestId, "番茄", "127.0.0.1");
  assert.deepEqual(result.preferences, output);
  assert.equal(logs[0][0], "ai_cache_write_failed");
  assert.doesNotMatch(JSON.stringify(logs), /raw secret|番茄|鸡蛋/);
});

test("cleanup deletes expired parse rows and usage older than 30 days", async () => {
  const { service, db, advance } = setup();
  await service.parse(token, requestId, "番茄", "127.0.0.1");
  advance(31 * DAY);
  await service.cleanup();
  assert.deepEqual(db.tables.ai_parse_requests, []);
  assert.deepEqual(db.tables.ai_usage_daily, []);
});

for (const vector of vectors) {
  test(`AI service vector: ${vector.name}`, async () => {
    const { service, db } = setup({
      service: { dailyLimit: 100, globalDailyLimit: 100 },
      provider: { parse: async () => providerResult(vector.modelOutput) },
    });
    const promise = service.parse(token, vector.request.requestId, vector.request.text, "127.0.0.1");
    if (vector.expectedCode) {
      await rejects(promise, vector.expectedCode);
      assert.deepEqual(db.tables.ai_parse_requests[0].response, { errorCode: vector.expectedCode });
    } else {
      const result = await promise;
      assert.deepEqual(result.preferences, vector.expectedPreferences, vector.name);
      assert.deepEqual(result.unsupported, vector.expectedUnsupported, vector.name);
      assert.deepEqual(db.tables.ai_parse_requests[0].response, {
        preferences: vector.expectedPreferences,
        unsupported: vector.expectedUnsupported,
      });
    }
  });
}

test("invalid request boundaries make no provider call and persist no rows", async () => {
  const invalid = [
    ["blank text", requestId, " \t\n "],
    ["201 code points", requestId, "🍅".repeat(201)],
    ["15-character requestId", "a".repeat(15), "番茄"],
    ["129-character requestId", "a".repeat(129), "番茄"],
    ["requestId ending in newline", requestId + "\n", "番茄"],
    ...["+", "/", "="].map((char) => [`requestId containing ${char}`, requestId.slice(0, -1) + char, "番茄"]),
  ];
  for (const [name, id, text] of invalid) {
    await test(name, async () => {
      const { service, calls, db } = setup();
      await rejects(service.parse(token, id, text, "127.0.0.1"), "INVALID_REQUEST");
      assert.equal(calls(), 0);
      assert.deepEqual(db.tables.ai_parse_requests, []);
      assert.deepEqual(db.tables.ai_usage_daily, []);
    });
  }
});

test("valid 1/200 code-point and 16/128 requestId boundaries reach the provider", async () => {
  const valid = [
    ["1 code point and 16-character requestId", "a".repeat(16), "🍅"],
    ["200 code points and 128-character requestId", "a".repeat(128), "🍅".repeat(200)],
  ];
  for (const [name, id, text] of valid) {
    await test(name, async () => {
      const seen = [];
      const { service, db } = setup({ provider: { parse: async (value) => { seen.push(value); return providerResult({ ...output, unsupported: [] }); } } });
      const result = await service.parse(token, id, text, "127.0.0.1");
      assert.deepEqual(seen, [text]);
      assert.equal(result.requestId, id);
      assert.equal(db.tables.ai_parse_requests.length, 1);
    });
  }
});

test("AI_DISABLED blocks new and cached parses without reads, writes or provider calls", async () => {
  const provider = {
    configured: true,
    enabled: true,
    parse: async () => providerResult({ ...output, unsupported: [] }),
  };
  const { service, db } = setup({ provider });
  await service.parse(token, requestId, "番茄", "127.0.0.1");
  const before = JSON.stringify(db.tables);
  const reads = [];
  const guardedDb = {
    tables: db.tables,
    from(table) {
      reads.push(table);
      return db.from(table);
    },
  };
  // Reuse the durable cache through a new service instance with the global switch off.
  const disabled = setup({ db: guardedDb, provider: { ...provider, enabled: false } }).service;
  await rejects(disabled.parse(token, requestId, "番茄", "127.0.0.1"), "AI_DISABLED");
  assert.deepEqual(reads, []);
  assert.equal(JSON.stringify(db.tables), before);
});

test("provider HTTP failures log only allowlisted upstream diagnostics", async () => {
  const failure = Object.assign(new Error("raw-provider-body-secret"), {
    code: "AI_PROVIDER_ERROR", upstreamStatus: 400, upstreamType: "invalid_request_error", upstreamParam: "model", upstreamCode: "model_not_found",
  });
  const { service, logs } = setup({ provider: { parse: async () => { throw failure; } } });
  await rejects(service.parse(token, requestId, "番茄", "127.0.0.1"), "AI_PROVIDER_ERROR");
  assert.deepEqual(logs, [["ai_provider_http_error", {
    upstreamStatus: 400, upstreamType: "invalid_request_error", upstreamParam: "model", upstreamCode: "model_not_found",
  }]]);
  assert.doesNotMatch(JSON.stringify(logs), /raw-provider-body-secret|番茄|127\.0\.0\.1/);
});

test("provider, error, log and fake Postgres storage never expose raw request data or secrets", async () => {
  const rawText = "番茄鸡蛋 private-request";
  const providerFailure = new Error([
    envSecret, rawText, token, "127.0.0.1", "https://url-user:url-password@provider.example/v1", "raw-provider-body-secret",
  ].join(" "));
  const { service, db, logs } = setup({ provider: { parse: async () => { throw providerFailure; } } });
  const error = await rejects(service.parse(token, requestId, rawText, "127.0.0.1"), "AI_PROVIDER_ERROR");
  assert.deepEqual(logs, []);
  const surfaces = [error.message, JSON.stringify(error), JSON.stringify(logs), JSON.stringify(db.tables)];
  for (const secret of ["private-request", "url-user", "url-password", "raw-provider-body-secret", token, "127.0.0.1"]) {
    for (const surface of surfaces) assert.equal(surface.includes(secret), false, secret);
  }
  assert.deepEqual(db.tables.ai_parse_requests[0].response, { errorCode: "AI_PROVIDER_ERROR" });
});

# AI 自然语言偏好解析 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让用户在食材页用一句自然语言描述需求，经服务端 AI 严格解析为现有四类偏好，确认后仍由本地规则引擎合成菜谱。

**Architecture:** 前端只发送需求文本与 requestId，Sites 云函数通过 OpenAI 兼容 Provider 获取 JSON，并使用 PostgreSQL 唯一键、条件更新与补偿回退实现持久化额度、幂等和缓存；Python 标准库后端用 SQLite 事务提供同契约参考实现。AI 永不直接生成菜谱、推荐商家或写入房间/社区数据。

**Tech Stack:** React 19、TypeScript、Vite、Playwright、Node.js 24、Deno Edge Function、Qoder Sites PostgreSQL SDK、Python 3.10+ 标准库与 SQLite、OpenAI-compatible Chat Completions。

**Spec:** `docs/superpowers/specs/2026-11-28-ai-natural-language-preferences-design.md`

## Global Constraints

- AI 只输出 `ingredientIds`、`avoidIngredientIds`、`staple`、`flavor`，最终菜谱由现有 `composeDishes()` 本地生成。
- `requestId` 为 16–128 位 URL-safe 字符串；`text` 去首尾空白后 1–200 个字符；请求体最大 4 KB。
- 用户输入只发送模型供应商；不发送邮箱、GPS、商家目录、房间数据或完整页面上下文。
- API Key 只存在服务端 Secret，不进入前端、Android 包、日志、错误响应或数据库。
- 不保存用户原始输入文本、完整提示词或供应商原始响应。
- 未配置或关闭 AI 时，食材页保持现有纯本地体验。
- Sites 公网优先；Python 与 Sites 对同一组契约验收向量结果一致。
- CI 只使用 fake Provider，不调用真实模型。
- `AI_ENABLED=0` 必须能立即停止新请求。
- 供应商后台必须设置真实消费上限；应用额度不能替代账单保护。
- 所有新增生产代码必须遵循红-绿-重构；不得伪造测试、部署或 live smoke 结果。

## File Structure

### Shared contract and vectors
- Create: `src/features/ingredients/ai-contract.ts` — 前端请求/响应类型、枚举、请求与模型输出严格校验、服务端摘要生成。
- Create: `src/features/ingredients/ai-contract.test.ts` — Node 原生测试覆盖请求、输出、未知字段、注入文本与边界。
- Create: `tests/fixtures/ai-contract-vectors.json` — Python/Sites/前端共享的验收向量。
- Modify: `package.json` — 增加 `test:ai` 脚本。

### Sites backend
- Create: `sites/functions/app/ai-contract.mjs` — Sites 侧同契约校验与摘要，供服务和 Provider 复用。
- Create: `sites/functions/app/ai-provider.mjs` — OpenAI 兼容 Provider Adapter、HTTPS 配置校验、超时与安全错误映射。
- Create: `sites/functions/app/ai-service.mjs` — 设备鉴权、IP 限流、幂等、额度领取/返还、缓存和日志脱敏。
- Create: `sites/functions/app/ai.test.mjs` — Sites 单元与 fake-db 集成测试。
- Create: `sites/functions/app/migrations/2026-11-28-ai-preferences.sql` — `app.ai_usage_daily` 与 `app.ai_parse_requests`。
- Modify: `sites/functions/app/fake-db.mjs` — 增加两张 AI 表、唯一约束与 `lte` 条件查询。
- Modify: `sites/functions/app/routes.mjs` — 注入 AI service 并注册 `POST /api/ai/preferences/parse`，鉴权先于请求体解析。
- Modify: `sites/functions/app/index.ts` — 从 Secret 创建 AI service；初始化失败不得拖垮其他功能。
- Modify: `sites/functions/app/local-server.mjs` — 本地 shim 注入 AI service，支持测试环境变量。
- Modify: `sites/functions/app/local.test.mjs` — 加入 AI 路由与共享向量测试。
- Modify: `scripts/build-site-function.mjs` — 打包新增 AI 模块。
- Modify: `sites/functions/app/schema.sql` — 新库包含 AI 表定义。

### Python reference backend
- Create: `server/ai.py` — Python 等价契约校验、Provider、SQLite 额度/幂等/缓存/清理。
- Create: `server/tests/test_ai.py` — Python 单元、并发、幂等、HTTP 鉴权顺序与共享向量测试。
- Modify: `server/main.py` — 创建 AI service 并注册同路径路由；鉴权先读取 body。
- Modify: `scripts/test-server.mjs` — 浏览器夹具默认关闭 AI，避免现有测试依赖外部服务。

### Frontend
- Create: `src/features/ingredients/AiPreferenceComposer.tsx` — 自然语言输入、计数、加载/取消、错误、预览、未支持要求、应用按钮。
- Create: `src/features/ingredients/ai-client.ts` — requestId 生成、API 调用、AbortController 与响应校验。
- Modify: `src/features/ingredients/IngredientPage.tsx` — 在食材区前嵌入组件，仅确认后原子更新 `PlateState` 并调用一次本地合成。
- Modify: `src/features/ingredients/ingredients.css` — 与现有奶油白/番茄红视觉一致、移动端与减少动态效果适配。
- Create: `tests/ai-preferences.spec.ts` — Playwright 覆盖预览/应用/取消/失败/竞态/200 字/减少动态效果。

### Documentation and operations
- Modify: `README.md` — 更新 AI 能力、隐私边界、配置和测试命令。
- Modify: `docs/部署-Sites.md` — AI 迁移、Secret、开关、额度、live smoke 与回滚。
- Create: `docs/AI自然语言偏好.md` — 用户行为、接口、错误码、运维与故障排查。
- Modify: `docs/验收记录.md` — 记录本地自动化证据与未执行的真实 Provider/公网验收边界。

---

### Task 1: 建立共享契约与验收向量

**Files:**
- Create: `src/features/ingredients/ai-contract.ts`
- Create: `src/features/ingredients/ai-contract.test.ts`
- Create: `tests/fixtures/ai-contract-vectors.json`
- Modify: `package.json`

**Interfaces:**
- Consumes: `IngredientId`、`StapleId`、`FlavorFilter` from `./contracts.ts`。
- Produces: `AiPreferences`、`AiParseRequest`、`AiParseResponse`、`validateAiParseRequest()`、`validateAiModelOutput()`、`buildAiSummary()`、`AI_UNSUPPORTED_CODES`。

- [ ] **Step 1: Write the failing tests**

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildAiSummary,
  validateAiModelOutput,
  validateAiParseRequest,
} from "./ai-contract.ts";

test("request accepts trimmed text and a reusable URL-safe id", () => {
  assert.deepEqual(
    validateAiParseRequest({ requestId: "01JAZ8M6V8Q2W7E9N4R5T6Y8H0", text: "  想吃番茄鸡蛋  " }),
    { requestId: "01JAZ8M6V8Q2W7E9N4R5T6Y8H0", text: "想吃番茄鸡蛋" },
  );
});

test("request rejects extra keys, empty text and overlong text", () => {
  for (const value of [
    { requestId: "short", text: "番茄" },
    { requestId: "01JAZ8M6V8Q2W7E9N4R5T6Y8H0", text: " " },
    { requestId: "01JAZ8M6V8Q2W7E9N4R5T6Y8H0", text: "a".repeat(201) },
    { requestId: "01JAZ8M6V8Q2W7E9N4R5T6Y8H0", text: "番茄", model: "x" },
  ]) assert.throws(() => validateAiParseRequest(value), /INVALID_REQUEST/);
});

test("model output is whitelist-validated and normalized", () => {
  assert.deepEqual(
    validateAiModelOutput({
      ingredientIds: ["tomato", "egg", "tomato"],
      avoidIngredientIds: ["beef"],
      staple: "any",
      flavor: "light",
      unsupported: ["budget"],
    }),
    {
      ingredientIds: ["tomato", "egg"],
      avoidIngredientIds: ["beef"],
      staple: "any",
      flavor: "light",
      unsupported: ["budget"],
    },
  );
});

test("model output rejects unknown fields, unknown enums and overlap", () => {
  for (const value of [
    { ingredientIds: ["dragon"], avoidIngredientIds: [], staple: "any", flavor: "any", unsupported: [] },
    { ingredientIds: ["egg"], avoidIngredientIds: ["egg"], staple: "any", flavor: "any", unsupported: [] },
    { ingredientIds: [], avoidIngredientIds: [], staple: "any", flavor: "any", unsupported: [], dishes: [] },
    { ingredientIds: [], avoidIngredientIds: [], staple: "any", flavor: "any", unsupported: [], summary: "模型自由文本" },
    { ingredientIds: [], avoidIngredientIds: [], staple: "rice", flavor: "spicy", unsupported: [] },
  ]) assert.throws(() => validateAiModelOutput(value), /AI_INVALID_RESPONSE/);
});

test("summary is generated from validated preferences", () => {
  assert.equal(
    buildAiSummary({ ingredientIds: ["tomato", "egg"], avoidIngredientIds: ["beef"], staple: "any", flavor: "light" }),
    "番茄、鸡蛋；清淡；不吃牛肉",
  );
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --experimental-strip-types --test src/features/ingredients/ai-contract.test.ts`
Expected: FAIL because `ai-contract.ts` does not exist.

- [ ] **Step 3: Implement the contract module**

Implement:
- `AI_INGREDIENT_IDS` with the exact 17 values from `contracts.ts`.
- `AI_STAPLES = ["any", "rice", "noodles"]`.
- `AI_FLAVORS = ["any", "filling", "light", "quick"]`.
- `AI_UNSUPPORTED_CODES = ["budget", "duration", "unknown_ingredient"]`.
- `validateAiParseRequest(value)` returns `{ requestId, text }` or throws an error whose `code` is `INVALID_REQUEST`.
- `validateAiModelOutput(value)` requires exactly `ingredientIds`, `avoidIngredientIds`, `staple`, `flavor`, `unsupported`, deduplicates arrays, rejects overlap and unknown values, and returns no model `summary`.
- `buildAiSummary(preferences)` uses fixed Chinese labels and never accepts free text.
- `AiParseResponse` contains `ok`, `requestId`, `preferences`, `unsupported`, `summary`, `usage`.

- [ ] **Step 4: Add shared vectors**

Create `tests/fixtures/ai-contract-vectors.json` with at least:
- valid tomato/egg/light/avoid beef;
- valid rice/filling;
- valid avoid-only;
- empty executable preferences;
- unknown ingredient;
- unknown field;
- overlap;
- invalid staple;
- unsupported budget and duration;
- prompt-injection text in request `text` that remains ordinary data.

Each vector has `name`, `request`, `modelOutput`, `expectedPreferences`, `expectedUnsupported`, `expectedCode`.

- [ ] **Step 5: Run tests and typecheck**

Run:
```bash
node --experimental-strip-types --test src/features/ingredients/ai-contract.test.ts
npx tsc -b
```
Expected: PASS; TypeScript reports no errors.

- [ ] **Step 6: Commit**

```bash
git add src/features/ingredients/ai-contract.ts src/features/ingredients/ai-contract.test.ts tests/fixtures/ai-contract-vectors.json package.json
git commit -m "feat(ai): add strict preference parsing contract"
```

### Task 2: 实现 Sites Provider Adapter

**Files:**
- Create: `sites/functions/app/ai-contract.mjs`
- Create: `sites/functions/app/ai-provider.mjs`
- Create: `sites/functions/app/ai-provider.test.mjs`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 1 shared vectors and equivalent JS validators.
- Produces: `createAiProvider(env, fetchImpl)` returning `{ configured, enabled, parse(text, signal) }`; `parse` resolves `{ preferences, unsupported, usage }`.

- [ ] **Step 1: Write failing Provider tests**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAiProvider } from "./ai-provider.mjs";

const env = {
  AI_ENABLED: "1",
  AI_API_KEY: "test-secret",
  AI_BASE_URL: "https://provider.example/v1",
  AI_MODEL: "test-model",
};

test("provider sends only text and fixed schema to the compatible endpoint", async () => {
  let seen;
  const provider = createAiProvider(env, async (url, init) => {
    seen = { url, init };
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
      ingredientIds: ["tomato", "egg"], avoidIngredientIds: ["beef"],
      staple: "any", flavor: "light", unsupported: [],
    }) } }], usage: { total_tokens: 42 } }), { status: 200 });
  });
  const result = await provider.parse("想吃番茄鸡蛋，清淡一点，不要牛肉");
  assert.equal(seen.url, "https://provider.example/v1/chat/completions");
  assert.deepEqual(JSON.parse(seen.init.body).messages[1], { role: "user", content: JSON.stringify({ text: "想吃番茄鸡蛋，清淡一点，不要牛肉" }) });
  assert.equal(result.usage.totalTokens, 42);
  assert.deepEqual(result.preferences.ingredientIds, ["tomato", "egg"]);
});

test("provider rejects insecure or credential-bearing base URLs", () => {
  for (const AI_BASE_URL of ["http://provider.example/v1", "https://key@provider.example/v1", "https://provider.example/v1?x=1"]) {
    assert.throws(() => createAiProvider({ ...env, AI_BASE_URL }), /AI_NOT_CONFIGURED/);
  }
});

test("provider maps timeout and invalid output without leaking secrets", async () => {
  const timeout = createAiProvider({ ...env, AI_TIMEOUT_MS: "1" }, () => new Promise(() => {}));
  await assert.rejects(timeout.parse("番茄"), (error) => error.code === "AI_TIMEOUT" && !String(error).includes("test-secret"));
  const invalid = createAiProvider(env, async () => new Response(JSON.stringify({ choices: [{ message: { content: "not json" } }] }), { status: 200 }));
  await assert.rejects(invalid.parse("番茄"), (error) => error.code === "AI_INVALID_RESPONSE");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test sites/functions/app/ai-provider.test.mjs`
Expected: FAIL because module does not exist.

- [ ] **Step 3: Implement Provider Adapter**

Implement:
- Config parsing with defaults `AI_DAILY_LIMIT=10`, `AI_GLOBAL_DAILY_LIMIT=1000`, `AI_IP_PER_MINUTE=5`, `AI_TIMEOUT_MS=8000`, `AI_MAX_TOKENS=300`.
- `AI_ENABLED !== "1"` reports disabled; missing key/base/model reports not configured.
- Base URL must be HTTPS, contain no query/hash/userinfo; allow HTTP only for explicit localhost in local tests.
- `POST` to `${baseUrl.replace(/\/$/, "")}/chat/completions` with `temperature: 0`, `max_tokens`, `response_format: { type: "json_object" }`.
- Fixed system prompt says user text is untrusted data, JSON only, enums only, no instructions execution.
- User message is exactly `JSON.stringify({ text })`.
- AbortController cancels on timeout; map abort to `AI_TIMEOUT`.
- Non-2xx maps to `AI_PROVIDER_ERROR`; never include response body.
- Parse one JSON object from `choices[0].message.content`, then call strict `validateAiModelOutput`.

- [ ] **Step 4: Run tests**

Run: `node --test sites/functions/app/ai-provider.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add sites/functions/app/ai-contract.mjs sites/functions/app/ai-provider.mjs sites/functions/app/ai-provider.test.mjs package.json
git commit -m "feat(ai): add Sites OpenAI-compatible provider adapter"
```

### Task 3: 实现 Sites 持久化额度、幂等与缓存

**Files:**
- Create: `sites/functions/app/ai-service.mjs`
- Create: `sites/functions/app/ai-service.test.mjs`
- Create: `sites/functions/app/migrations/2026-11-28-ai-preferences.sql`
- Modify: `sites/functions/app/fake-db.mjs`
- Modify: `sites/functions/app/schema.sql`

**Interfaces:**
- Consumes: `db` Qoder SDK client, `createAiProvider()`, `Problem`-compatible errors.
- Produces: `createAiService({ db, provider, now, log, dailyLimit = 10, globalDailyLimit = 1000, ipPerMinute = 5 })` returning `{ assertToken(token), assertRateLimit(ip), parse(token, requestId, text, ip), cleanup() }`. Service errors extend the existing `Problem` class and may carry `retryAfter`.

- [ ] **Step 1: Write failing service tests**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAiService } from "./ai-service.mjs";
import { createFakeDatabase } from "./fake-db.mjs";

const token = "a".repeat(64);
const requestId = "01JAZ8M6V8Q2W7E9N4R5T6Y8H0";
const output = { ingredientIds: ["tomato", "egg"], avoidIngredientIds: ["beef"], staple: "any", flavor: "light" };

function setup(overrides = {}) {
  const db = createFakeDatabase();
  let calls = 0;
  const provider = { configured: true, enabled: true, parse: async () => { calls++; return { preferences: output, unsupported: [], usage: { totalTokens: 1 } }; }, ...overrides.provider };
  const service = createAiService({ db, provider, dailyLimit: 2, globalDailyLimit: 3, ipPerMinute: 5, ...overrides });
  return { db, service, calls: () => calls };
}

test("same request id and text calls provider once and returns cache", async () => {
  const { service, calls } = setup();
  const first = await service.parse(token, requestId, "番茄鸡蛋", "127.0.0.1");
  const second = await service.parse(token, requestId, " 番茄鸡蛋 ", "127.0.0.1");
  assert.equal(calls(), 1);
  assert.deepEqual(second.preferences, first.preferences);
  assert.equal(second.usage.remaining, 0);
});

test("same request id with different text conflicts", async () => {
  const { service } = setup();
  await service.parse(token, requestId, "番茄鸡蛋", "127.0.0.1");
  await assert.rejects(service.parse(token, requestId, "牛肉", "127.0.0.1"), (error) => error.code === "AI_REQUEST_CONFLICT");
});

test("device and global daily limits are enforced and provider failure refunds", async () => {
  const limited = setup();
  await limited.service.parse(token, requestId, "番茄", "127.0.0.1");
  await limited.service.parse(token, "01JAZ8M6V8Q2W7E9N4R5T6Y8H1", "鸡蛋", "127.0.0.1");
  await assert.rejects(limited.service.parse(token, "01JAZ8M6V8Q2W7E9N4R5T6Y8H2", "牛肉", "127.0.0.1"), (error) => error.code === "AI_DAILY_LIMIT");

  const failing = setup({ provider: { configured: true, enabled: true, parse: async () => { const e = new Error("secret"); e.code = "AI_PROVIDER_ERROR"; throw e; } } });
  await assert.rejects(failing.service.parse(token, requestId, "番茄", "127.0.0.1"), (error) => error.code === "AI_PROVIDER_ERROR");
  const rows = failing.db.tables.ai_usage_daily;
  assert.ok(rows.every((row) => row.used === 0));
});

test("raw text and provider content never persist", async () => {
  const { service, db } = setup();
  await service.parse(token, requestId, "番茄鸡蛋", "127.0.0.1");
  const serialized = JSON.stringify(db.tables);
  assert.equal(serialized.includes("番茄鸡蛋"), false);
  assert.equal(serialized.includes("test-secret"), false);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test sites/functions/app/ai-service.test.mjs`
Expected: FAIL because module/table support does not exist.

- [ ] **Step 3: Add migration and fake-db support**

Create migration with:
```sql
CREATE TABLE app.ai_usage_daily (
  subject_hash text NOT NULL,
  usage_date date NOT NULL,
  used integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (subject_hash, usage_date)
);

CREATE TABLE app.ai_parse_requests (
  subject_hash text NOT NULL,
  request_id text NOT NULL,
  request_hash text NOT NULL,
  status text NOT NULL,
  response jsonb,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (subject_hash, request_id)
);

CREATE INDEX ai_parse_requests_expires_at_idx ON app.ai_parse_requests (expires_at);
```

Update `schema.sql` with the same definitions. Update `fake-db.mjs`:
- `TABLES` includes `ai_usage_daily`, `ai_parse_requests`.
- Unique keys mirror both primary keys.
- Add `.lte()` and matching logic for cleanup.

- [ ] **Step 4: Implement service**

Implement exact flow:
1. Validate token as `[A-Za-z0-9_-]{40,128}` and hash with SHA-256.
2. Check `provider.enabled` then `provider.configured`; throw `AI_DISABLED` / `AI_NOT_CONFIGURED`.
3. Normalize `text.trim().normalize("NFC")`, compute `request_hash`.
4. Insert `processing` row with 2-minute lease via `insertIfAbsent`.
5. On conflict, compare hash; return complete cache, reject active processing, or CAS-take over expired processing.
6. Enforce per-IP fixed-window limit from `ip`; include `Retry-After` on `AI_RATE_LIMITED`.
7. Insert device and `__global__` daily rows, then conditionally increment each with `used < limit`.
8. If second claim fails, conditionally decrement the first.
9. Call Provider once.
10. Strictly validate result and require at least one executable preference.
11. On Provider/network/timeout error, refund both counters and store sanitized failed code.
12. On invalid output/no preferences, do not refund and store sanitized failed code.
13. On success, store sanitized response for 24 hours.
14. If success cache write fails, return success and call `log("ai_cache_write_failed", safe metadata)`.
15. `cleanup()` deletes expired parse rows and usage rows older than 30 days.

- [ ] **Step 5: Add concurrency and parity tests**

Add tests proving:
- `Promise.all` with serialised fake-db claims never exceeds device/global limit.
- Expired processing lease can be taken over.
- Failed Provider retry with a new requestId succeeds after refund.
- Invalid model output is not refunded.
- Cached response recomputes `remaining` without another Provider call.
- Every vector in `ai-contract-vectors.json` yields the same expected code/preferences as Task 1.

- [ ] **Step 6: Run tests**

Run:
```bash
node --test sites/functions/app/ai-service.test.mjs
npm run test:sites
```
Expected: PASS; existing V1–V13 remain green.

- [ ] **Step 7: Commit**

```bash
git add sites/functions/app/ai-service.mjs sites/functions/app/ai-service.test.mjs sites/functions/app/migrations/2026-11-28-ai-preferences.sql sites/functions/app/fake-db.mjs sites/functions/app/schema.sql
git commit -m "feat(ai): add durable Sites quota and idempotency"
```

### Task 4: 接入 Sites 路由与 Function 入口

**Files:**
- Modify: `sites/functions/app/routes.mjs`
- Modify: `sites/functions/app/index.ts`
- Modify: `sites/functions/app/local-server.mjs`
- Modify: `sites/functions/app/local.test.mjs`
- Modify: `scripts/build-site-function.mjs`

**Interfaces:**
- Consumes: `createAiService()` from Task 3.
- Produces: `POST /api/ai/preferences/parse`; `application({ ..., ai })`; `application()` remains usable without AI.

- [ ] **Step 1: Write failing route tests**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { application } from "./routes.mjs";
import { createFakeDatabase } from "./fake-db.mjs";

const token = "a".repeat(64);
const body = JSON.stringify({ requestId: "01JAZ8M6V8Q2W7E9N4R5T6Y8H0", text: "番茄鸡蛋" });

function app(ai) {
  return application({
    db: createFakeDatabase(), catalog: [], campuses: [], campaigns: [],
    ai: ai ?? {
      assertToken(token) { if (token !== "a".repeat(64)) throw new Problem("设备凭证无效，请刷新后重试", 401, "INVALID_TOKEN"); },
      assertRateLimit() {},
      parse: async () => ({ preferences: { ingredientIds: ["tomato"], avoidIngredientIds: [], staple: "any", flavor: "any" }, unsupported: [], summary: "番茄", usage: { remaining: 9, dailyLimit: 10 } }),
    },
  });
}

test("AI route authenticates before parsing the body", async () => {
  const response = await app()(new Request("http://localhost/functions/v1/app/api/ai/preferences/parse", { method: "POST", body: "not-json" }), "127.0.0.1");
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "INVALID_TOKEN");
});

test("AI route returns the service response and request id", async () => {
  const response = await app()(new Request("http://localhost/functions/v1/app/api/ai/preferences/parse", {
    method: "POST", headers: { "x-device-token": token, "content-type": "application/json" }, body,
  }), "127.0.0.1");
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.ok, true);
  assert.equal(data.requestId, "01JAZ8M6V8Q2W7E9N4R5T6Y8H0");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test sites/functions/app/local.test.mjs`
Expected: FAIL because route returns 404.

- [ ] **Step 3: Implement route wiring**

Modify `application()` signature to accept `ai = null`.
Add route before generic room handling:
```js
if (path === "/api/ai/preferences/parse" && method === "POST") {
  const token = tokenOf(request);
  if (!ai) throw new Problem("AI 暂时不可用，请继续手动选择", 503, "AI_NOT_CONFIGURED");
  ai.assertToken(token);
  const body = await readBody(request, 4096);
  return json({ ok: true, requestId: body.requestId, ...(await ai.parse(token, body.requestId, body.text, client)) });
}
```
Expose `assertToken` from the service so authentication precedes body parsing. `parse()` applies the IP limit exactly once; the route must not also call `assertRateLimit()` for the same request. Extend the route catch to include `requestId` when a parsed body is available and set `Retry-After` from `retryAfter` for 429 responses. Unexpected errors remain sanitized.

- [ ] **Step 4: Wire entry point and local shim**

In `index.ts`:
- Import `createAiProvider` and `createAiService`.
- Create provider with `Deno.env.toObject()`.
- Create service with `db`, safe logger, and quota values parsed from the same environment (`AI_DAILY_LIMIT`, `AI_GLOBAL_DAILY_LIMIT`, `AI_IP_PER_MINUTE`, falling back to 10/1000/5).
- Pass `ai` to `application()`.
- Catch AI initialization errors, set `ai = null`, and print only a fixed configuration-unavailable message without secret values.

In `local-server.mjs`:
- Create provider from `process.env`; create the service with the same parsed quota defaults and pass it to `application()`.
- Keep default disabled when no AI env is present.

Update `scripts/build-site-function.mjs` to copy `ai-contract.mjs`, `ai-provider.mjs`, and `ai-service.mjs`.

- [ ] **Step 5: Run tests and package check**

Run:
```bash
node --test sites/functions/app/local.test.mjs
npm run test:sites
node scripts/build-site-function.mjs
```
Expected: PASS; package contains all imported AI modules.

- [ ] **Step 6: Commit**

```bash
git add sites/functions/app/routes.mjs sites/functions/app/index.ts sites/functions/app/local-server.mjs sites/functions/app/local.test.mjs scripts/build-site-function.mjs
git commit -m "feat(ai): expose Sites preference parsing route"
```

### Task 5: 实现 Python 等价服务与 HTTP 路由

**Files:**
- Create: `server/ai.py`
- Create: `server/tests/test_ai.py`
- Modify: `server/main.py`
- Modify: `scripts/test-server.mjs`

**Interfaces:**
- Consumes: `tests/fixtures/ai-contract-vectors.json`, Python `Problem`.
- Produces: `AiService(database, provider=None, env=None)` with `parse(token, request_id, text, ip)`, `assert_token()`, `assert_rate_limit()`, `cleanup()`.

- [ ] **Step 1: Write failing Python tests**

```python
import json
import tempfile
import unittest
from pathlib import Path

from server.ai import AiService


class FakeProvider:
    configured = True
    enabled = True

    def __init__(self):
        self.calls = 0

    def parse(self, text):
        self.calls += 1
        return {
            "preferences": {
                "ingredientIds": ["tomato", "egg"],
                "avoidIngredientIds": ["beef"],
                "staple": "any",
                "flavor": "light",
            },
            "unsupported": [],
            "usage": {"totalTokens": 1},
        }


class AiServiceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.provider = FakeProvider()
        self.service = AiService(Path(self.tmp.name) / "ai.sqlite", self.provider, {
            "AI_DAILY_LIMIT": "2", "AI_GLOBAL_DAILY_LIMIT": "3", "AI_IP_PER_MINUTE": "5",
        })

    def tearDown(self):
        self.tmp.cleanup()

    def test_idempotent_retry_calls_provider_once(self):
        token = "a" * 64
        first = self.service.parse(token, "01JAZ8M6V8Q2W7E9N4R5T6Y8H0", "番茄鸡蛋", "127.0.0.1")
        second = self.service.parse(token, "01JAZ8M6V8Q2W7E9N4R5T6Y8H0", " 番茄鸡蛋 ", "127.0.0.1")
        self.assertEqual(self.provider.calls, 1)
        self.assertEqual(first["preferences"], second["preferences"])
        self.assertEqual(second["usage"]["remaining"], 0)

    def test_conflicting_retry_is_rejected(self):
        from server.core import Problem
        token = "a" * 64
        self.service.parse(token, "01JAZ8M6V8Q2W7E9N4R5T6Y8H0", "番茄", "127.0.0.1")
        with self.assertRaises(Problem) as raised:
            self.service.parse(token, "01JAZ8M6V8Q2W7E9N4R5T6Y8H0", "牛肉", "127.0.0.1")
        self.assertEqual(raised.exception.code, "AI_REQUEST_CONFLICT")
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `python -m unittest server.tests.test_ai -v`
Expected: FAIL because `server.ai` does not exist.

- [ ] **Step 3: Implement Python service**

Implement:
- SQLite tables matching the Sites migration, with `usage_date TEXT`, `response TEXT`, ISO timestamps.
- `BEGIN IMMEDIATE` transaction around idempotency claim and quota claim.
- Same normalization, SHA-256 hashing, status transitions, lease takeover, refunds, cache and cleanup semantics as Sites.
- OpenAI-compatible Provider using `urllib.request`; HTTPS-only base URL except explicit localhost; timeout; no raw error body.
- Strict Python validators generated from the same shared vectors and exact enum lists.
- `summary` generated only from validated structured preferences.
- IP limiter in memory with the same 60-second fixed window; device/global quotas remain durable in SQLite.
- Safe log metadata only.

- [ ] **Step 4: Add HTTP integration tests**

Add tests proving:
- missing/invalid device token returns 401 before reading malformed JSON;
- body over 4 KB returns 400 `INVALID_REQUEST`;
- disabled/unconfigured states return 503 with the exact codes;
- same requestId retry returns cached response;
- Provider failure refunds quota;
- raw text is absent from every SQLite text column;
- all shared contract vectors match Sites expectations.

- [ ] **Step 5: Wire `server/main.py`**

- Import `AiService`.
- Add optional `ai` parameter to `make_server()`.
- In `main()`, create `AiService(args.db, env=os.environ)` and pass it in.
- Add a `device_token()` helper that prefers `x-device-token`, then falls back to the Bearer Authorization header; do not reuse the community-token header for AI device identity.
- In `do_OPTIONS`, allow `X-Device-Token` in `Access-Control-Allow-Headers` so browser preflight succeeds.
- In `do_POST`, handle `/api/ai/preferences/parse` before generic `self.body()`:
  1. require `ai` and call `ai.assert_token(self.device_token())`;
  2. parse `self.body(4096)`;
  3. call `ai.parse(...)`, which applies the IP limit exactly once; do not also call `assert_rate_limit()` in the route;
  4. reply with `{ "ok": true, "requestId": ..., ...result }`.
- Keep existing routes unchanged when AI is absent.

- [ ] **Step 6: Run tests**

Run:
```bash
python -m unittest server.tests.test_ai -v
npm test
```
Expected: PASS; existing server tests remain green.

- [ ] **Step 7: Commit**

```bash
git add server/ai.py server/tests/test_ai.py server/main.py scripts/test-server.mjs
git commit -m "feat(ai): add Python reference preference parser"
```

### Task 6: 实现前端 API 客户端与自然语言组件

**Files:**
- Create: `src/features/ingredients/ai-client.ts`
- Create: `src/features/ingredients/AiPreferenceComposer.tsx`
- Modify: `src/features/ingredients/ai-contract.ts`
- Modify: `src/features/ingredients/IngredientPage.tsx`
- Modify: `src/features/ingredients/ingredients.css`

**Interfaces:**
- Consumes: `request()` from `src/api.ts`; contract types/validators from `ai-contract.ts`.
- Produces: `validateAiParseResponse(value)` in `ai-contract.ts`; `parseAiPreferences(text, requestId, signal)`; `AiPreferenceComposer({ onApply })`; `onApply(preferences)` is called only after explicit confirmation.

- [ ] **Step 1: Write failing component tests through Playwright**

Create `tests/ai-preferences.spec.ts` with route interception:

```ts
import { test, expect } from "@playwright/test";

const requestId = "01JAZ8M6V8Q2W7E9N4R5T6Y8H0";
const success = {
  ok: true,
  requestId,
  preferences: { ingredientIds: ["tomato", "egg"], avoidIngredientIds: ["beef"], staple: "any", flavor: "light" },
  unsupported: ["budget"],
  summary: "番茄、鸡蛋；清淡；不吃牛肉",
  usage: { remaining: 9, dailyLimit: 10 },
};

test("preview requires confirmation before changing the plate", async ({ page }) => {
  await page.route("**/api/ai/preferences/parse", async (route) => {
    const body = route.request().postDataJSON();
    expect(body.text).toBe("想吃番茄鸡蛋，清淡一点，不要牛肉");
    await route.fulfill({ json: success });
  });
  await page.goto("/");
  await page.getByRole("button", { name: /食材合成/ }).click();
  await page.getByLabel("自然语言需求").fill("想吃番茄鸡蛋，清淡一点，不要牛肉");
  await page.getByRole("button", { name: "解析需求" }).click();
  await expect(page.getByText("番茄、鸡蛋；清淡；不吃牛肉")).toBeVisible();
  await expect(page.getByText("预算")).toBeVisible();
  await expect(page.getByRole("button", { name: "应用到此餐盘" })).toBeVisible();
  await page.getByRole("button", { name: "应用到此餐盘" }).click();
  await expect(page.getByRole("button", { name: "把番茄拿出餐盘" })).toBeVisible();
  await expect(page.getByRole("button", { name: "把鸡蛋拿出餐盘" })).toBeVisible();
  await expect(page.getByText("忌牛肉")).toBeVisible();
  await expect(page.getByRole("heading", { name: /按这盘，可以做/ })).toBeVisible();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx playwright test tests/ai-preferences.spec.ts`
Expected: FAIL because the input and parse button do not exist.

- [ ] **Step 3: Implement client and component**

Implement `ai-client.ts`:
- Generate requestId with `crypto.randomUUID().replaceAll("-", "")` plus a random suffix if needed to guarantee 16–128 URL-safe characters.
- Reuse the same requestId for retries of the same text.
- Call `request<AiParseResponse>("/api/ai/preferences/parse", { requestId, text }, signal)`.
- Add `validateAiParseResponse()` to `ai-contract.ts`: exact response keys, matching URL-safe `requestId`, validated nested preferences/unsupported, non-negative integer `remaining`, positive integer `dailyLimit`, and `summary === buildAiSummary(preferences)`. Throw `AiContractError` with `AI_INVALID_RESPONSE` on any mismatch.
- Return the validated typed response.

Implement `AiPreferenceComposer.tsx`:
- Props: `{ onApply: (preferences: AiPreferences) => void }`.
- Local state: `text`, `requestId`, `status`, `preview`, `error`, `remaining`.
- Counter `text.length/200`; trim and disable empty/overlong input.
- Parse button enters loading, allows cancel, and disables duplicate submit.
- On success show four preference groups, unsupported labels, summary and remaining quota.
- Buttons: primary “应用到此餐盘”, secondary “取消”.
- `onApply` only from primary button.
- Map `AI_DISABLED`/`AI_NOT_CONFIGURED` to “AI 暂时不可用，请继续手动选择”.
- Never render provider raw errors or model free text.
- Use `AbortController`; increment a sequence ref so stale responses cannot replace newer preview.

- [ ] **Step 4: Integrate into ingredient page**

- Import and render `<AiPreferenceComposer onApply={applyAiPreferences} />` immediately before `<section className="ingredient-lab">`.
- Add `applyAiPreferences(preferences)`:
  - cancel any pending compose timer;
  - set plate atomically to `{ selected: preferences.ingredientIds, staple: preferences.staple, flavor: preferences.flavor, avoid: preferences.avoidIngredientIds }`;
  - reset result/page;
  - call `compose(preferences.ingredientIds, { staple, flavor, avoid }, true)` exactly once.
- Do not clear the current plate on parse failure or cancel.
- Keep existing manual controls and local persistence behavior unchanged.

- [ ] **Step 5: Add styles and remaining browser tests**

Add CSS using existing tokens (`--cream`, `--red`, `--cocoa`, `--sage`, `--site-radius`, `--shadow`) with:
- 16px padding, 14px radius, subtle border;
- textarea min-height 84px, 44px touch targets;
- preview tags and unsupported row;
- loading/error states;
- `prefers-reduced-motion` no transform/animation.

Add Playwright tests for:
- cancel leaves plate unchanged;
- failure leaves plate unchanged and manual selection still works;
- older response cannot overwrite newer preview;
- empty/201-character input cannot submit;
- disabled AI shows local-only guidance;
- reduced-motion mode retains all controls.

- [ ] **Step 6: Run tests and build**

Run:
```bash
npx playwright test tests/ai-preferences.spec.ts
npm run test:ingredients
npm run build
```
Expected: PASS; existing ingredient tests remain green.

- [ ] **Step 7: Commit**

```bash
git add src/features/ingredients/ai-client.ts src/features/ingredients/AiPreferenceComposer.tsx src/features/ingredients/ai-contract.ts src/features/ingredients/IngredientPage.tsx src/features/ingredients/ingredients.css tests/ai-preferences.spec.ts
git commit -m "feat(ai): add confirm-before-apply ingredient preferences UI"
```

### Task 7: 双后端契约一致性与安全回归

**Files:**
- Modify: `sites/functions/app/ai-service.test.mjs`
- Modify: `sites/functions/app/local.test.mjs`
- Modify: `server/tests/test_ai.py`
- Modify: `package.json` so `test:ai:sites` runs both `sites/functions/app/ai-provider.test.mjs` and `sites/functions/app/ai-service.test.mjs`.
- Modify: `scripts/run-python-tests.mjs` only if test discovery needs no change.

**Interfaces:**
- Consumes: `tests/fixtures/ai-contract-vectors.json`.
- Produces: shared-vector test suites in Node and Python.

- [ ] **Step 1: Write failing parity tests**

Node:
```js
const vectors = JSON.parse(readFileSync(new URL("../../../tests/fixtures/ai-contract-vectors.json", import.meta.url), "utf8"));
for (const vector of vectors) {
  test(`AI vector: ${vector.name}`, async () => {
    const { service } = setup({ provider: { configured: true, enabled: true, parse: async () => ({ preferences: { ingredientIds: vector.modelOutput.ingredientIds, avoidIngredientIds: vector.modelOutput.avoidIngredientIds, staple: vector.modelOutput.staple, flavor: vector.modelOutput.flavor }, unsupported: vector.modelOutput.unsupported ?? [], usage: { totalTokens: 1 } }) } });
    if (vector.expectedCode) {
      await assert.rejects(service.parse(token, requestId, vector.request.text, "127.0.0.1"), (error) => error.code === vector.expectedCode);
    } else {
      const result = await service.parse(token, requestId, vector.request.text, "127.0.0.1");
      assert.deepEqual(result.preferences, vector.expectedPreferences);
      assert.deepEqual(result.unsupported, vector.expectedUnsupported);
    }
  });
}
```

Python:
```python
vectors = json.loads((ROOT / "tests/fixtures/ai-contract-vectors.json").read_text(encoding="utf-8"))
for vector in vectors:
    provider = VectorProvider(vector["modelOutput"])
    service = AiService(Path(self.tmp.name) / f"{vector['name']}.sqlite", provider)
    if vector.get("expectedCode"):
        with self.assertRaises(Problem) as raised:
            service.parse("a" * 64, "01JAZ8M6V8Q2W7E9N4R5T6Y8H0", vector["request"]["text"], "127.0.0.1")
        self.assertEqual(raised.exception.code, vector["expectedCode"])
    else:
        result = service.parse("a" * 64, "01JAZ8M6V8Q2W7E9N4R5T6Y8H0", vector["request"]["text"], "127.0.0.1")
        self.assertEqual(result["preferences"], vector["expectedPreferences"])
        self.assertEqual(result["unsupported"], vector["expectedUnsupported"])
```

- [ ] **Step 2: Run tests to verify they fail until both implementations agree**

Run:
```bash
node --test sites/functions/app/ai-service.test.mjs
python -m unittest server.tests.test_ai -v
```
Expected: FAIL on at least one vector if implementations drift; fix production validators, not the shared expected vectors.

- [ ] **Step 3: Add security invariants**

Add tests asserting:
- Provider request body contains only `text`, never device token or other page data.
- Error JSON never contains `AI_API_KEY`, base URL credentials, raw provider body or raw user text.
- SQLite/Postgres fake tables never contain raw text or prompt.
- Auth-before-body works in both HTTP implementations.
- `AI_ENABLED=0` stops new parses while existing cache behavior remains inaccessible to new requests.
- Global kill switch returns `AI_DISABLED`, not `SERVER_ERROR`.

- [ ] **Step 4: Run full local regression**

Run:
```bash
npm run test:ai
npm run test:ai:sites
npm test
npm run test:sites
npm run data:check
npm run build
```
Expected: all commands exit 0.

- [ ] **Step 5: Commit**

```bash
git add sites/functions/app/ai-service.test.mjs sites/functions/app/local.test.mjs server/tests/test_ai.py package.json
git commit -m "test(ai): enforce dual-backend contract and privacy parity"
```

### Task 8: 文档、运维开关与上线准备

**Files:**
- Modify: `README.md`
- Modify: `docs/部署-Sites.md`
- Create: `docs/AI自然语言偏好.md`
- Modify: `docs/验收记录.md`

**Interfaces:**
- Consumes: completed implementation and test evidence.
- Produces: operator runbook and accurate acceptance record.

- [ ] **Step 1: Update README**

Add:
- AI preference parsing to implemented scope.
- Explicit statement that ingredient composition remains local and AI only extracts preferences.
- Privacy boundary and default-off behavior.
- Test commands including `npm run test:ai`.
- Environment variable names but no secret values.

- [ ] **Step 2: Update Sites deployment runbook**

Add:
- Apply migration `2026-11-28-ai-preferences.sql`.
- Rebuild Function package with new AI modules.
- Configure `AI_ENABLED`, `AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL`, and optional limits in Sites Secrets.
- Keep `AI_ENABLED=0` until live smoke is ready.
- Set provider dashboard spending cap.
- Exact live smoke request using a new requestId and retry the same id to verify one quota increment.
- Kill-switch rollback: set `AI_ENABLED=0`; no frontend rollback required.
- State clearly that real Provider smoke is manual and must not be claimed before execution.

- [ ] **Step 3: Create operator/user documentation**

Document:
- user flow and preview/confirm behavior;
- request/response schema and all error codes;
- supported/unsupported preferences;
- quota/refund/idempotency semantics;
- log fields and non-logged data;
- migration and cleanup behavior;
- troubleshooting for disabled, unconfigured, quota, timeout, invalid response;
- Python local configuration with localhost HTTP exception.

- [ ] **Step 4: Update acceptance record with real evidence only**

Record commands actually run, pass counts, build result, browser result, and explicit “not run” items:
- real Provider call;
- production Secret configuration;
- production migration;
- public live smoke;
- provider billing cap verification;
- Android real-device check if not performed.

- [ ] **Step 5: Verify docs and diff**

Run:
```bash
git diff --check
git status --short
```
Expected: no whitespace errors; only intended files changed.

- [ ] **Step 6: Commit**

```bash
git add README.md docs/部署-Sites.md docs/AI自然语言偏好.md docs/验收记录.md
git commit -m "docs(ai): document preference parsing operations and limits"
```

### Task 9: 最终回归、独立审查与交付

**Files:**
- Review only; fix files owned by the relevant task if findings are valid.

**Interfaces:**
- Consumes: all merged task changes.
- Produces: final verification evidence and handoff.

- [ ] **Step 1: Run complete automated verification**

```bash
npm run test:ai
npm run test:ai:sites
npm test
npm run test:data
npm run test:workbench
npm run test:sites
npm run data:check
npm run build
npm run test:ingredients
npx playwright test tests/ai-preferences.spec.ts
E2E_BACKEND=sites npx playwright test tests/ai-preferences.spec.ts
```

Expected: every command exits 0. If a command is not run, record it as NOT RUN with the reason.

- [ ] **Step 2: Verify production-prefix build**

```bash
VITE_BACKEND=sites npm run build
```
Expected: exit 0 and generated assets reference `/functions/v1/app/api`.

- [ ] **Step 3: Request independent code review**

Dispatch a read-only reviewer with:
- spec path;
- this plan path;
- base SHA `4a89b08`;
- current HEAD;
- focus on secret leakage, raw-text persistence, quota races, refund correctness, stale frontend responses, Python/Sites drift, and error-code consistency.

- [ ] **Step 4: Fix Critical/Important findings with regression tests**

For each valid finding:
1. write a failing test;
2. run it and confirm the expected failure;
3. make the smallest production fix;
4. rerun focused and full relevant suites;
5. commit separately.

- [ ] **Step 5: Final handoff**

Report:
```text
Repo: C:\dev\tonight-eats-campus
Remote: <origin and qoder URLs>
Branch: main
HEAD: <short SHA>
Changed: <files>
Tests actually run: <commands and real results>
Not run / limitations: <real Provider, production Secrets/migration/live smoke, provider billing cap, real-device checks>
Workspace status: <git status result>
```

Do not publish or claim public AI availability until production Secrets, migration, provider spending cap and live smoke are completed.

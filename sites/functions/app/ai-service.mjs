// Durable Sites quota, idempotency and cache. Managed SQL has no multi-statement
// transactions: claims and lease takeovers are single-row conditional updates,
// with compensating refunds when the second quota claim fails.
import { buildAiSummary, validateAiModelOutput, validateAiParseRequest } from "./ai-contract.mjs";
import { Problem } from "./routes.mjs";

const LEASE_MS = 2 * 60_000;
const JOIN_WINDOW_MS = 12_000;
const CACHE_MS = 24 * 60 * 60_000;
const RETENTION_MS = 30 * 24 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const GLOBAL_SUBJECT = "__global__";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{40,128}$/;
const PREFERENCE_KEYS = ["ingredientIds", "avoidIngredientIds", "staple", "flavor"];
const ERRORS = {
  INVALID_TOKEN: [401, "设备凭证无效，请刷新后重试"],
  AI_DISABLED: [503, "AI 偏好解析暂未开启"],
  AI_NOT_CONFIGURED: [503, "AI 偏好解析暂未配置"],
  INVALID_REQUEST: [400, "请求内容或请求标识不正确"],
  AI_REQUEST_CONFLICT: [409, "同一请求标识不能用于不同内容"],
  AI_REQUEST_IN_PROGRESS: [409, "该请求正在解析，请稍后重试"],
  AI_RATE_LIMITED: [429, "操作有点频繁，请稍后重试"],
  AI_DAILY_LIMIT: [429, "今天的 AI 解析次数用完啦，明天再来吧"],
  AI_PROVIDER_ERROR: [502, "AI 服务暂时不可用，请稍后重试"],
  AI_INVALID_RESPONSE: [502, "AI 返回的偏好格式不正确"],
  AI_NO_PREFERENCES: [422, "没有识别到可执行的食材偏好"],
  AI_TIMEOUT: [504, "AI 解析超时，请稍后重试"],
};
const NON_REFUNDABLE = new Set(["AI_INVALID_RESPONSE", "AI_NO_PREFERENCES", "AI_DAILY_LIMIT", "AI_RATE_LIMITED", "AI_REQUEST_CONFLICT", "AI_REQUEST_IN_PROGRESS"]);
const sha256 = async (text) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
  .map((b) => b.toString(16).padStart(2, "0")).join("");
const shanghaiDate = (ms) => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date(ms));
const secondsUntilShanghaiMidnight = (ms) => Math.ceil(
  (Date.parse(`${shanghaiDate(ms)}T00:00:00+08:00`) + DAY_MS - ms) / 1000,
);

class AiServiceProblem extends Problem {
  constructor(code, retryAfter) {
    const [status, message] = ERRORS[code] ?? ERRORS.AI_PROVIDER_ERROR;
    super(message, status, ERRORS[code] ? code : "AI_PROVIDER_ERROR");
    if (retryAfter !== undefined) {
      this.retryAfter = retryAfter;
      this["Retry-After"] = String(retryAfter);
    }
  }
}

function stableError(error) {
  return new AiServiceProblem(ERRORS[error?.code] ? error.code : "AI_PROVIDER_ERROR");
}

function exactKeys(value, keys) {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export function createAiService({ db, provider, now = () => Date.now(), log = () => {}, dailyLimit = 10, globalDailyLimit = 1000, ipPerMinute = 5, joinWindowMs = JOIN_WINDOW_MS }) {
  for (const limit of [dailyLimit, globalDailyLimit, ipPerMinute]) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new TypeError("AI limits must be positive safe integers");
  }
  const clock = () => {
    const value = now();
    const ms = value instanceof Date ? value.getTime() : value;
    if (!Number.isFinite(ms)) throw new AiServiceProblem("AI_PROVIDER_ERROR");
    return ms;
  };
  const rows = (result) => {
    if (result?.error) throw new AiServiceProblem("AI_PROVIDER_ERROR");
    return result?.data ?? [];
  };
  const safeLog = (event, metadata = {}) => {
    try { log(event, metadata); } catch { /* Logging must never change the request outcome. */ }
  };
  const ipWindows = new Map();

  async function assertToken(token) {
    if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) throw new AiServiceProblem("INVALID_TOKEN");
    return sha256(token);
  }

  async function assertRateLimit(ip) {
    const ms = clock();
    const windowMs = 60_000;
    const start = Math.floor(ms / windowMs) * windowMs;
    // Ephemeral per-isolate state only; IP addresses are never written to storage.
    const key = String(ip ?? "unknown");
    const previous = ipWindows.get(key);
    const window = !previous || previous.reset <= ms ? { count: 0, reset: start + windowMs } : previous;
    if (window.count >= ipPerMinute) {
      throw new AiServiceProblem("AI_RATE_LIMITED", Math.max(1, Math.ceil((window.reset - ms) / 1000)));
    }
    window.count++;
    ipWindows.set(key, window);
    // Opportunistic bounded cleanup; rate state is never persisted.
    if (ipWindows.size > 10_000) {
      for (const [candidate, value] of ipWindows) if (value.reset <= ms) ipWindows.delete(candidate);
    }
  }

  function requestKey(subjectHash, requestId) {
    return db.from("ai_parse_requests").eq("subject_hash", subjectHash).eq("request_id", requestId);
  }

  async function readRequest(subjectHash, requestId) {
    return rows(await requestKey(subjectHash, requestId).select("*").limit(1))[0] ?? null;
  }

  async function remaining(subjectHash, date) {
    const row = rows(await db.from("ai_usage_daily").select("used")
      .eq("subject_hash", subjectHash).eq("usage_date", date).limit(1))[0];
    return Math.max(0, dailyLimit - (row?.used ?? 0));
  }

  async function cachedResult(row, subjectHash, date) {
    let validated;
    try {
      if (!exactKeys(row.response, ["preferences", "unsupported"])
        || !exactKeys(row.response.preferences, PREFERENCE_KEYS)) throw new Error("invalid cache");
      validated = validateAiModelOutput({ ...row.response.preferences, unsupported: row.response.unsupported });
    } catch {
      throw new AiServiceProblem("AI_INVALID_RESPONSE");
    }
    return {
      ok: true,
      requestId: row.request_id,
      preferences: {
        ingredientIds: validated.ingredientIds,
        avoidIngredientIds: validated.avoidIngredientIds,
        staple: validated.staple,
        flavor: validated.flavor,
      },
      unsupported: validated.unsupported,
      summary: buildAiSummary(validated),
      usage: { remaining: await remaining(subjectHash, date), dailyLimit },
    };
  }

  async function acquire(subjectHash, requestId, requestHash, ms, leaseExpires) {
    const inserted = await db.from("ai_parse_requests").insertIfAbsent({
      subject_hash: subjectHash,
      request_id: requestId,
      request_hash: requestHash,
      status: "processing",
      response: null,
      created_at: new Date(ms).toISOString(),
      expires_at: leaseExpires,
    }, { onConflict: "subject_hash,request_id" }).select("request_id");
    if (inserted?.error) throw new AiServiceProblem("AI_PROVIDER_ERROR");
    if ((inserted?.data ?? []).length > 0) return { acquired: true, leaseExpires };

    const joinDeadline = ms + joinWindowMs;
    for (let attempt = 0; attempt < 3; attempt++) {
      let existing = await readRequest(subjectHash, requestId);
      if (!existing) continue;
      if (existing.request_hash !== requestHash) throw new AiServiceProblem("AI_REQUEST_CONFLICT");
      if (existing.status === "processing" && joinWindowMs > 0) {
        while (clock() < joinDeadline) {
          await new Promise((resolve) => setTimeout(resolve, Math.min(100, joinDeadline - clock())));
          const latest = await readRequest(subjectHash, requestId);
          if (!latest) break;
          if (latest.request_hash !== requestHash) throw new AiServiceProblem("AI_REQUEST_CONFLICT");
          if (latest.status === "complete") return { acquired: false, existing: latest };
          if (latest.status === "failed") {
            const code = ERRORS[latest.response?.errorCode] ? latest.response.errorCode : "AI_PROVIDER_ERROR";
            throw new AiServiceProblem(code, code === "AI_DAILY_LIMIT" ? secondsUntilShanghaiMidnight(clock()) : undefined);
          }
          existing = latest;
          if (existing.status !== "processing" || Date.parse(existing.expires_at) <= clock()) break;
        }
      }
      if (Date.parse(existing.expires_at) > clock()) {
        if (existing.status === "complete") return { acquired: false, existing };
        if (existing.status === "failed") {
          const code = ERRORS[existing.response?.errorCode] ? existing.response.errorCode : "AI_PROVIDER_ERROR";
          throw new AiServiceProblem(code, code === "AI_DAILY_LIMIT" ? secondsUntilShanghaiMidnight(clock()) : undefined);
        }
        if (existing.status === "processing") throw new AiServiceProblem("AI_REQUEST_IN_PROGRESS");
        throw new AiServiceProblem("AI_PROVIDER_ERROR");
      }
      const takeoverMs = clock();
      const takeoverLeaseExpires = new Date(takeoverMs + LEASE_MS).toISOString();
      const taken = rows(await requestKey(subjectHash, requestId).eq("status", existing.status)
        .lte("expires_at", new Date(takeoverMs).toISOString()).update({
          request_hash: requestHash,
          status: "processing",
          response: null,
          created_at: new Date(takeoverMs).toISOString(),
          expires_at: takeoverLeaseExpires,
        }).select("request_id"));
      if (taken.length > 0) return { acquired: true, leaseExpires: takeoverLeaseExpires };
    }
    throw new AiServiceProblem("AI_REQUEST_IN_PROGRESS");
  }

  async function ensureUsage(subjectHash, date, ms) {
    const result = await db.from("ai_usage_daily").insertIfAbsent({
      subject_hash: subjectHash, usage_date: date, used: 0, updated_at: new Date(ms).toISOString(),
    }, { onConflict: "subject_hash,usage_date" });
    if (result?.error) throw new AiServiceProblem("AI_PROVIDER_ERROR");
  }

  async function claim(subjectHash, date, limit, ms) {
    await ensureUsage(subjectHash, date, ms);
    // A read/compute/write alone would lose concurrent increments. The observed
    // count is part of the same conditional UPDATE predicate, so only one winner
    // can advance it. Bounded contention retries reread the authoritative count.
    for (let attempt = 0; attempt < 64; attempt++) {
      const used = await readUsed(subjectHash, date);
      if (used >= limit) return false;
      const claimed = rows(await db.from("ai_usage_daily")
        .update({ used: used + 1, updated_at: new Date(ms).toISOString() })
        .eq("subject_hash", subjectHash).eq("usage_date", date).eq("used", used).lt("used", limit)
        .select("subject_hash"));
      if (claimed.length > 0) return true;
    }
    throw new AiServiceProblem("AI_PROVIDER_ERROR");
  }

  async function refund(subjectHash, date, ms) {
    try {
      for (let attempt = 0; attempt < 64; attempt++) {
        const used = await readUsed(subjectHash, date);
        if (used <= 0) return;
        const result = await db.from("ai_usage_daily")
          .update({ used: used - 1, updated_at: new Date(ms).toISOString() })
          .eq("subject_hash", subjectHash).eq("usage_date", date).eq("used", used).gt("used", 0)
          .select("subject_hash");
        if (result?.error) {
          safeLog("ai_quota_refund_failed", { subjectHash });
          return;
        }
        if (result.data.length > 0) return;
      }
    } catch {
      // Refund is best-effort compensation; never replace the primary error.
    }
    safeLog("ai_quota_refund_failed", { subjectHash });
  }

  async function readUsed(subjectHash, date) {
    return rows(await db.from("ai_usage_daily").select("used").eq("subject_hash", subjectHash).eq("usage_date", date).limit(1))[0]?.used ?? 0;
  }

  async function finalize(subjectHash, requestId, leaseExpires, status, response, ms) {
    return rows(await requestKey(subjectHash, requestId).eq("status", "processing").eq("expires_at", leaseExpires)
      .update({ status, response, expires_at: new Date(ms + CACHE_MS).toISOString() }).select("request_id"));
  }

  async function failRequest(context, error) {
    try {
      await finalize(context.subjectHash, context.requestId, context.leaseExpires, "failed", { errorCode: error.code }, clock());
    } catch {
      safeLog("ai_cache_write_failed", { subjectHash: context.subjectHash, requestId: context.requestId, status: "failed" });
    }
  }

  async function parse(token, requestId, text, ip) {
    const subjectHash = await assertToken(token);
    if (!provider?.enabled) throw new AiServiceProblem("AI_DISABLED");
    if (!provider?.configured) throw new AiServiceProblem("AI_NOT_CONFIGURED");
    let request;
    try {
      request = validateAiParseRequest({ requestId, text });
    } catch {
      throw new AiServiceProblem("INVALID_REQUEST");
    }
    await assertRateLimit(ip);
    const ms = clock();
    const requestHash = await sha256(request.text.normalize("NFC"));
    const leaseExpires = new Date(ms + LEASE_MS).toISOString();
    const context = { subjectHash, requestId, leaseExpires };
    let claimed = false;
    let deviceClaimDate;
    let deviceClaimMs;
    let globalClaimDate;
    let globalClaimMs;

    try {
      const acquired = await acquire(subjectHash, requestId, requestHash, ms, leaseExpires);
      context.leaseExpires = acquired.leaseExpires;
      if (!acquired.acquired) {
        if (acquired.existing.status === "complete") return await cachedResult(acquired.existing, subjectHash, shanghaiDate(clock()));
        throw new AiServiceProblem("AI_PROVIDER_ERROR");
      }
      deviceClaimMs = clock();
      deviceClaimDate = shanghaiDate(deviceClaimMs);
      const deviceClaimed = await claim(subjectHash, deviceClaimDate, dailyLimit, deviceClaimMs);
      if (!deviceClaimed) {
        const error = new AiServiceProblem("AI_DAILY_LIMIT", secondsUntilShanghaiMidnight(deviceClaimMs));
        await failRequest(context, error);
        throw error;
      }
      let globalClaimed;
      try {
        globalClaimMs = clock();
        globalClaimDate = shanghaiDate(globalClaimMs);
        globalClaimed = await claim(GLOBAL_SUBJECT, globalClaimDate, globalDailyLimit, globalClaimMs);
      } catch (error) {
        // The global write may have had an unknown outcome. Refund only the
        // confirmed device claim; a speculative global refund could delete
        // another request's usage. An ambiguous write may leak one count.
        await refund(subjectHash, deviceClaimDate, deviceClaimMs);
        throw error;
      }
      if (!globalClaimed) {
        await refund(subjectHash, deviceClaimDate, deviceClaimMs);
        const error = new AiServiceProblem("AI_DAILY_LIMIT", secondsUntilShanghaiMidnight(globalClaimMs));
        await failRequest(context, error);
        throw error;
      }
      claimed = true;

      let validated;
      try {
        const result = await provider.parse(request.text.normalize("NFC"), undefined, requestId);
        if (!exactKeys(result, ["preferences", "unsupported", "usage"])
          || !exactKeys(result.preferences, PREFERENCE_KEYS)
          || !(exactKeys(result.usage, []) || exactKeys(result.usage, ["totalTokens"]))
          || (Object.hasOwn(result.usage, "totalTokens") && (!Number.isSafeInteger(result.usage.totalTokens) || result.usage.totalTokens < 0))) {
          throw new AiServiceProblem("AI_INVALID_RESPONSE");
        }
        validated = validateAiModelOutput({ ...result.preferences, unsupported: result.unsupported });
        if (validated.ingredientIds.length === 0 && validated.avoidIngredientIds.length === 0
          && validated.staple === "any" && validated.flavor === "any") throw new AiServiceProblem("AI_NO_PREFERENCES");
      } catch (error) {
        if (error?.code === "AI_PROVIDER_ERROR" && Number.isInteger(error.upstreamStatus)) {
          const metadata = { upstreamStatus: error.upstreamStatus };
          for (const key of ["upstreamType", "upstreamParam", "upstreamCode"]) {
            if (typeof error[key] === "string" && /^[A-Za-z0-9_.:/\[\]-]{1,64}$/.test(error[key])) metadata[key] = error[key];
          }
          safeLog("ai_provider_http_error", metadata);
        }
        const sanitized = stableError(error);
        if (sanitized.code === "AI_PROVIDER_ERROR" || sanitized.code === "AI_TIMEOUT") {
          await refund(subjectHash, deviceClaimDate, deviceClaimMs);
          await refund(GLOBAL_SUBJECT, globalClaimDate, globalClaimMs);
          claimed = false;
        }
        await failRequest(context, sanitized);
        throw sanitized;
      }

      // Provider output is now authoritative: post-success cache/usage failures
      // must not refund a completed model call or turn it into a retryable error.
      claimed = false;
      const response = {
        preferences: {
          ingredientIds: validated.ingredientIds,
          avoidIngredientIds: validated.avoidIngredientIds,
          staple: validated.staple,
          flavor: validated.flavor,
        },
        unsupported: validated.unsupported,
      };
      try {
        const written = await finalize(subjectHash, requestId, context.leaseExpires, "complete", response, clock());
        if (written.length === 0) throw new Error("cache write missed");
      } catch {
        safeLog("ai_cache_write_failed", { subjectHash, requestId, status: "complete" });
      }
      return {
        ok: true,
        requestId,
        ...response,
        summary: buildAiSummary(validated),
        usage: { remaining: await remaining(subjectHash, shanghaiDate(clock())), dailyLimit },
      };
    } catch (error) {
      const sanitized = error instanceof AiServiceProblem ? error : stableError(error);
      if (sanitized.code === "AI_DAILY_LIMIT") {
        const retryAfter = secondsUntilShanghaiMidnight(clock());
        sanitized.retryAfter = retryAfter;
        sanitized["Retry-After"] = String(retryAfter);
      }
      if (claimed && !NON_REFUNDABLE.has(sanitized.code)) {
        await refund(subjectHash, deviceClaimDate, deviceClaimMs);
        await refund(GLOBAL_SUBJECT, globalClaimDate, globalClaimMs);
      }
      if (sanitized.code !== "AI_REQUEST_CONFLICT" && sanitized.code !== "AI_REQUEST_IN_PROGRESS") await failRequest(context, sanitized);
      throw sanitized;
    }
  }

  async function cleanup() {
    const ms = clock();
    rows(await db.from("ai_parse_requests").lt("expires_at", new Date(ms).toISOString()).delete());
    const cutoff = shanghaiDate(ms - RETENTION_MS);
    rows(await db.from("ai_usage_daily").lt("usage_date", cutoff).delete());
  }

  return { assertToken, assertRateLimit, parse, cleanup };
}

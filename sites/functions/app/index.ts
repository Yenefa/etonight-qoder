// Qoder Sites Function entry. The platform injects ./_qoder/* before deployment and
// supplies QODER_DATABASE in Tenant Secrets; the database client reads it per request.
// Routes and payloads mirror server/main.py so the frontend contract is unchanged.
import { createDatabaseClient, createSiteContext, errorResponse } from "./_qoder/backend.mjs";
import { application } from "./routes.mjs";
import { catalog } from "./catalog.mjs";
import { campuses } from "./campuses.mjs";
import { campaigns } from "./campaigns.mjs";
import { createCommunityService, CommunityProblem } from "./community.mjs";
import { createFeedService } from "./feed.mjs";
import { createAiProvider } from "./ai-provider.mjs";
import { createAiService } from "./ai-service.mjs";

const db = createDatabaseClient();
const env = Deno.env.toObject();
const aiLog = (event, metadata = {}) => console.error(JSON.stringify({ scope: "ai", event, ...metadata }));
const aiQuota = (name, fallback) => {
  const value = env[name];
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new TypeError("Invalid AI quota configuration");
  return parsed;
};
let ai = null;
try {
  const provider = createAiProvider(env);
  ai = createAiService({
    db,
    provider,
    log: aiLog,
    dailyLimit: aiQuota("AI_DAILY_LIMIT", 10),
    globalDailyLimit: aiQuota("AI_GLOBAL_DAILY_LIMIT", 1000),
    ipPerMinute: aiQuota("AI_IP_PER_MINUTE", 5),
  });
} catch {
  ai = null;
  console.error("AI configuration unavailable; continuing without AI");
}

// Storage and the community tables are optional. A missing adapter or an
// unapplied migration must degrade to "community disabled", never take the whole
// site down.
let storage = null;
try {
  const mod = await import("./_qoder/storage.mjs");
  storage = mod.createStorageClient();
} catch {
  storage = null;
}

async function sendMail(to, code) {
  const key = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("RESEND_FROM");
  if (!key || !from)
    throw new CommunityProblem("邮件服务尚未配置", 503, "EMAIL_NOT_CONFIGURED");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      from,
      to: [to],
      subject: "今晚吃什么 · 登录验证码",
      text: `你的验证码是 ${code}，5 分钟内有效。不是本人操作请忽略。`,
    }),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new CommunityProblem("验证码发送失败，请稍后再试", 502, "EMAIL_FAILED");
  }
  await response.body?.cancel().catch(() => {});
}

let community = null;
try {
  community = await createCommunityService({
    db,
    catalog,
    campuses,
    campaignsSeed: campaigns,
    storage,
    sendMail,
    adminPasscode: Deno.env.get("ADMIN_PASSCODE") || null,
    devOtp: Deno.env.get("COMMUNITY_DEV_OTP") === "1",
  });
} catch {
  community = null;
}

// The feed ships enabled with this release; FEED_ENABLED=0 remains a kill switch.
let feed = null;
if (community && Deno.env.get("FEED_ENABLED") !== "0") {
  try {
    feed = createFeedService({ db, community, catalog, campuses });
  } catch {
    feed = null;
  }
}

const handle = application({ db, catalog, campuses, campaigns, community, ai, feed });

Deno.serve(async (request) => {
  let context;
  try {
    context = createSiteContext(request);
    return await handle(context.request ?? request);
  } catch (error) {
    return errorResponse(error, context?.requestId);
  }
});

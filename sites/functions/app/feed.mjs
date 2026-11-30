// 饭搭子社区 feed for the Qoder Sites function (Deno + managed PostgreSQL).
// Mirrors server/community.py. The managed database exposes no multi-statement
// transactions, so every state change is a single insert with a unique key, a
// single-row conditional update, or a recomputed authoritative row count.
//
// Feed routes are owned by this module. When FEED_ENABLED is not "1" the router
// answers every /api/community/* and /api/admin/community/* request with
// 503 FEED_DISABLED, so the legacy community pages keep working untouched.
import { CommunityProblem } from "./community.mjs";

const COMMUNITY_TYPES = {
  merchant_offer: "限时优惠",
  merchant_new: "新品上架",
  merchant_story: "店铺日常",
  user_review: "同学晒图",
  user_ask: "求推荐",
  user_suggestion: "给商家提建议",
};
const MERCHANT_TYPES = new Set(["merchant_offer", "merchant_new", "merchant_story"]);
const USER_TYPES = new Set(["user_review", "user_ask", "user_suggestion"]);
const REPORT_PRIORITIES = {
  food_safety: "P0",
  privacy: "P1",
  fraud: "P1",
  harassment: "P1",
  fake_offer: "P2",
  spam: "P2",
  copyright: "P2",
  other: "P3",
};
const REPORT_REASONS = {
  food_safety: "食品安全",
  privacy: "隐私泄露",
  fraud: "欺诈/假优惠",
  harassment: "人身攻击",
  fake_offer: "虚假优惠",
  spam: "广告/站外导流",
  copyright: "盗图/侵权",
  other: "其他",
};
const SENSITIVE_TERMS = [
  "微信", "加我", "二维码", "代购", "博彩", "贷款", "返现", "有偿删帖",
  "包治", "根治", "最便宜", "第一名",
];
const FEED_TABS = new Set(["recommend", "merchant", "user", "following"]);
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const typeLabel = (type) => (hasOwn(COMMUNITY_TYPES, type) ? COMMUNITY_TYPES[type] : type);
const reasonLabel = (reason) => (hasOwn(REPORT_REASONS, reason) ? REPORT_REASONS[reason] : reason);
const QUEUE_STATUSES = new Set(["pending", "needs_changes", "author_only", "published", "removed"]);
const REPORT_STATUSES = new Set(["open", "resolved", "dismissed"]);
const APPEAL_STATUSES = new Set(["open", "upheld", "overturned"]);
const MERCHANT_STATUSES = new Set(["verified", "suspended", "revoked"]);
const PENALTY_ACTIONS = new Set(["warn", "mute", "ban", "unban"]);
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export const FEED_RULES = {
  version: "1.0",
  updatedAt: "2026-11-25",
  rules: [
    "真店真人：商家认证后才能发优惠；同学分享真实体验，不冒充、不刷评。",
    "说清优惠：写清价格、原价、时间、限量、使用条件；不玩“最终解释权”。",
    "真实体验：晒图注明“个人体验”；不盗图、不编造、不组织刷好评。",
    "友善表达：可以吐槽菜品，不攻击个人；不泄露隐私、不网暴。",
    "不刷屏：不发无关广告、二维码、站外联系方式；重复内容会折叠。",
    "食品安全走私密通道：有证据的投诉优先处理，不在评论区公开审判。",
    "处理可申诉：被处理会收到理由；48 小时内可申诉，由另一名管理员复核。",
  ],
};

const nowMs = () => Date.now();
const nowSeconds = () => Date.now() / 1000;
const iso = (ms) => new Date(ms).toISOString();
const EPOCH_ISO = "1970-01-01T00:00:00.000Z";
const hex = (bytes) => [...crypto.getRandomValues(new Uint8Array(bytes))]
  .map((b) => b.toString(16).padStart(2, "0")).join("");
const newId = (prefix) => `${prefix}_${hex(8)}`;

// moderation_actions.id and user_penalties.id are bigints in Postgres so the
// admin page can keep treating them as numbers. No sequences in the Sites DDL
// subset: derive a collision-resistant numeric id and retry on a unique clash.
let numericTick = 0;
const numericId = () => Date.now() * 1024 + (numericTick = (numericTick + 1) % 1024);

const secondsOf = (value) => {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return value;
  if (value instanceof Date) return value.getTime() / 1000;
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? ms / 1000 : null;
};
const parseMs = (value, field) => {
  if (value === null || value === undefined || String(value).trim() === "")
    throw new CommunityProblem(`请填写${field}`);
  const ms = typeof value === "number"
    ? (Number.isFinite(value) ? value : NaN)
    : Date.parse(String(value).trim().replace("Z", "+00:00"));
  if (!Number.isFinite(ms)) throw new CommunityProblem(`${field}格式不正确`);
  return ms;
};
const textLength = (value) => [...String(value ?? "")].length;
const sliceText = (value, max) => [...String(value ?? "")].slice(0, max).join("");
const asCount = (value) => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
};

const DEFAULT_NICKNAME_STRIP = /[^0-9A-Za-z\u4e00-\u9fff_-]+/g;
function defaultNickname(email) {
  const local = String(email ?? "").split("@")[0].trim();
  const cleaned = local.replace(DEFAULT_NICKNAME_STRIP, "");
  return sliceText(cleaned, 18) || "同学";
}

function normalizeEmail(value) {
  const text = String(value ?? "").trim().toLowerCase();
  if (!EMAIL_RE.test(text) || text.length > 120) throw new CommunityProblem("请输入有效的邮箱地址");
  return text;
}

function riskFlagsOf(row) {
  if (Array.isArray(row?.risk_flags)) return row.risk_flags;
  try {
    const parsed = JSON.parse(row?.risk_flags ?? "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const MERCHANT_ID_STRIP = /[^0-9A-Za-z_-]+/g;
const merchantIdFor = (vendorId) => `m_${String(vendorId ?? "").replace(MERCHANT_ID_STRIP, "_").slice(0, 42)}`;

export function createFeedService({ db, community, catalog = [], campuses = [] }) {
  if (!community) throw new TypeError("feed requires the community service");
  const campusById = Object.fromEntries((campuses ?? []).filter((c) => c?.id).map((c) => [c.id, c]));
  const rows = (result) => {
    if (result?.error)
      throw new CommunityProblem(result.error.message ?? "服务暂时忙", result.error.status ?? 500, result.error.code ?? "SERVER_ERROR");
    return result?.data ?? [];
  };
  const all = async (table, predicates = []) => {
    let q = db.from(table).select("*");
    for (const [key, value] of predicates) q = value === null ? q.is(key, null) : q.eq(key, value);
    return rows(await q);
  };
  const one = async (table, predicates) => (await all(table, predicates))[0] ?? null;

  const audit = (actor, action, target = null, detail = null) =>
    community.audit(actor, action, target, detail);

  const insertNumericRow = async (table, payload) => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const row = { ...payload, id: payload.id ?? numericId() };
      const inserted = rows(await db.from(table).insertIfAbsent(row, { onConflict: "id" }).select("id"));
      if (inserted.length) return row;
    }
    throw new CommunityProblem("服务暂时忙，请稍后重试", 500, "SERVER_ERROR");
  };

  // Users -------------------------------------------------------------
  const userRow = async (userId, cache = null) => {
    if (!userId) return null;
    if (cache?.users?.has(userId)) return cache.users.get(userId);
    const row = await one("users", [["id", userId]]);
    if (cache?.users) cache.users.set(userId, row);
    return row;
  };
  const userProfile = async (userRef, cache = null) => {
    const row = typeof userRef === "string" ? await userRow(userRef, cache) : userRef;
    if (!row) return { id: "", nickname: "同学" };
    const muted = secondsOf(row.muted_until);
    return {
      id: row.id,
      nickname: row.nickname || defaultNickname(row.email),
      // A Sites row defaults muted_until to now(); only an active mute is exposed.
      mutedUntil: muted && muted > nowSeconds() ? muted : 0,
      banned: Boolean(row.banned),
    };
  };
  const publicUser = (profile, includeEmail = false) => {
    const data = { id: profile.id, nickname: profile.nickname };
    if (includeEmail) data.email = profile.email;
    return data;
  };
  const assertCanWrite = async (user) => {
    const row = await userRow(user.id);
    if (row?.banned)
      throw new CommunityProblem("账号已被限制发帖/评论，可联系管理员申诉", 403, "USER_BANNED");
    const muted = secondsOf(row?.muted_until);
    if (muted && muted > nowSeconds())
      throw new CommunityProblem("账号处于禁言期，暂时不能发帖/评论", 429, "USER_MUTED");
  };

  // Vendors / merchants ----------------------------------------------
  const loadVendors = async () => {
    const vendors = new Map();
    for (const item of catalog) if (item?.id) vendors.set(item.id, item);
    try {
      for (const item of await community.communityVendors()) if (!vendors.has(item.id)) vendors.set(item.id, item);
    } catch {
      // A vendor read failure must not hide the catalog-backed feed.
    }
    return vendors;
  };
  const vendorPublic = (vendor) => {
    if (!vendor) return null;
    return {
      id: vendor.id ?? null,
      name: vendor.name ?? null,
      image: vendor.image || "/food-fallback.svg",
      kind: vendor.kind ?? null,
      category: vendor.category ?? null,
      region: vendor.region ?? null,
      price: vendor.price ?? null,
      locationLabel: vendor.locationLabel ?? null,
      locationNote: vendor.locationNote ?? null,
      locationPrecision: vendor.locationPrecision ?? null,
      hoursNote: vendor.hoursNote ?? null,
      coordinates: vendor.coordinates ?? null,
    };
  };
  const campusForVendor = (vendorId) => {
    for (const campus of campuses) {
      const ids = campus?.catalogIds ?? [];
      if (!ids.length || ids.includes(vendorId)) return campus.id;
    }
    return campuses[0]?.id ?? "";
  };
  const merchantById = async (merchantId, cache = null) => {
    if (!merchantId) return null;
    if (cache?.merchants?.has(merchantId)) return cache.merchants.get(merchantId);
    const row = await one("merchant_accounts", [["id", merchantId]]);
    if (cache?.merchants) cache.merchants.set(merchantId, row);
    return row;
  };
  const merchantForUser = async (userId) => {
    const list = await all("merchant_accounts", [["owner_user_id", userId], ["status", "verified"]]);
    list.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    return list[0] ?? null;
  };
  const merchantForVendor = async (vendorId) => {
    if (!vendorId) return null;
    return one("merchant_accounts", [["vendor_id", vendorId], ["status", "verified"]]);
  };
  const merchantRowView = (row) => row && {
    ...row,
    created_at: secondsOf(row.created_at),
    verified_at: secondsOf(row.verified_at),
  };
  const canManagePost = async (post, viewer, cache = null) => {
    if (!viewer) return false;
    const merchant = post.merchant_id
      ? await merchantById(post.merchant_id, cache)
      : await merchantForVendor(post.vendor_id);
    return Boolean(merchant && merchant.status === "verified" && merchant.owner_user_id === viewer.id);
  };

  // Post / comment views ----------------------------------------------
  const mediaOf = async (postId) => {
    const list = await all("post_media", [["post_id", postId]]);
    list.sort((a, b) => (Number(a.sort) - Number(b.sort)) || String(a.id).localeCompare(String(b.id)));
    return list.map((row) => ({ url: row.url }));
  };
  const offerOf = async (postId) => {
    const row = await one("post_offers", [["post_id", postId]]);
    if (!row) return null;
    return {
      dealTitle: row.deal_title,
      price: row.price,
      originalPrice: row.original_price,
      validFrom: secondsOf(row.valid_from),
      validUntil: secondsOf(row.valid_until),
      quotaPerDay: row.quota_per_day,
      usage: row.usage,
    };
  };
  const commentView = async (row, viewer, canManage, cache) => {
    const author = await userProfile(row.author_user_id, cache);
    let viewerHelpful = false;
    if (viewer) {
      viewerHelpful = Boolean(await one("reactions", [
        ["user_id", viewer.id], ["target_type", "comment"], ["target_id", row.id], ["kind", "helpful"],
      ]));
    }
    return {
      id: row.id,
      kind: row.kind,
      body: row.body,
      status: row.status,
      suggestionStatus: row.suggestion_status ?? null,
      merchantReply: row.merchant_reply ?? null,
      merchantReplyAt: secondsOf(row.merchant_reply_at),
      helpfulCount: asCount(row.helpful_count),
      viewerHelpful,
      createdAt: secondsOf(row.created_at),
      author: publicUser(author),
      isAuthor: Boolean(viewer && viewer.id === row.author_user_id),
      canReply: Boolean(canManage),
      canSetSuggestion: Boolean(canManage && row.kind === "suggestion"),
    };
  };
  const postView = async (row, viewer, vendors, { includeComments = false, includeEmail = false, cache = null } = {}) => {
    const author = await userRow(row.author_user_id, cache);
    const authorProfile = await userProfile(author, cache);
    const merchant = await merchantById(row.merchant_id, cache);
    const vendor = vendors.get(row.vendor_id) ?? null;
    const canManage = await canManagePost(row, viewer, cache);
    let wanted = false;
    let helpful = false;
    let following = false;
    if (viewer) {
      wanted = Boolean(await one("reactions", [
        ["user_id", viewer.id], ["target_type", "post"], ["target_id", row.id], ["kind", "want"],
      ]));
      helpful = Boolean(await one("reactions", [
        ["user_id", viewer.id], ["target_type", "post"], ["target_id", row.id], ["kind", "helpful"],
      ]));
      const followType = row.merchant_id ? "merchant" : "user";
      const followId = row.merchant_id || row.author_user_id;
      following = Boolean(await one("community_follows", [
        ["user_id", viewer.id], ["target_type", followType], ["target_id", followId],
      ]));
    }
    const commentRows = await all("comments", [["post_id", row.id]]);
    commentRows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    const latest = commentRows.find((comment) => comment.status === "published" && !comment.hidden_by_report) ?? null;
    const comments = [];
    if (includeComments) {
      for (const comment of commentRows) {
        const commentAuthor = await userRow(comment.author_user_id, cache);
        const own = Boolean(viewer && viewer.id === comment.author_user_id);
        if (commentAuthor?.banned && !canManage && !own) continue;
        if (comment.hidden_by_report && !canManage && !own) continue;
        if (comment.status !== "published" && !canManage && !own) continue;
        comments.push(await commentView(comment, viewer, canManage, cache));
      }
    }
    return {
      id: row.id,
      type: row.type,
      typeLabel: typeLabel(row.type),
      title: row.title,
      body: row.body,
      status: row.status,
      reviewStatus: row.review_status,
      riskLevel: row.risk_level,
      riskFlags: riskFlagsOf(row),
      reviewNote: row.review_note ?? null,
      suggestionStatus: row.suggestion_status ?? null,
      merchantReply: row.merchant_reply ?? null,
      merchantReplyAt: secondsOf(row.merchant_reply_at),
      wantCount: asCount(row.want_count),
      helpfulCount: asCount(row.helpful_count),
      commentCount: asCount(row.comment_count),
      reportCount: asCount(row.report_count),
      createdAt: secondsOf(row.created_at),
      publishedAt: secondsOf(row.published_at),
      expiresAt: secondsOf(row.expires_at),
      campusId: row.campus_id,
      campusName: (hasOwn(campusById, row.campus_id) ? campusById[row.campus_id]?.name : null) ?? row.campus_id,
      author: includeEmail && author
        ? { ...publicUser(authorProfile), email: author.email }
        : publicUser(authorProfile),
      merchant: merchant && {
        id: merchant.id,
        name: merchant.name,
        vendorId: merchant.vendor_id,
        status: merchant.status,
        ownerUserId: merchant.owner_user_id,
      },
      vendor: vendorPublic(vendor),
      media: await mediaOf(row.id),
      offer: await offerOf(row.id),
      latestComment: latest && {
        body: latest.body,
        author: publicUser(await userProfile(latest.author_user_id, cache)),
      },
      comments,
      viewer: {
        wanted,
        helpful,
        following,
        isAuthor: Boolean(viewer && viewer.id === row.author_user_id),
        canReply: canManage,
        canSetSuggestion: Boolean(canManage && row.type === "user_suggestion"),
      },
    };
  };
  const canViewPost = (post, viewer, canManage) => {
    if (post.status === "published" && !post.hidden_by_report) return true;
    if (!viewer) return false;
    return viewer.id === post.author_user_id || canManage;
  };

  const expirePosts = async () => {
    const now = nowMs();
    await db.from("community_posts")
      .update({ status: "expired", updated_at: iso(now) })
      .eq("type", "merchant_offer").eq("status", "published")
      .lt("expires_at", iso(now));
  };

  // Feed --------------------------------------------------------------
  const feed = async (viewer = null, { campusId = null, tab = "recommend", type = null, q = null } = {}) => {
    await expirePosts();
    let campus = String(campusId ?? "") || (campuses[0]?.id ?? "");
    if (campuses.length && !hasOwn(campusById, campus)) campus = campuses[0].id;
    const selectedTab = FEED_TABS.has(tab) ? tab : "recommend";
    if (type && !hasOwn(COMMUNITY_TYPES, type)) throw new CommunityProblem("内容类型无效");
    const serverTime = nowSeconds();
    if (selectedTab === "following" && !viewer)
      return { posts: [], nextCursor: null, serverTime, campusId: campus, tab: selectedTab };

    const now = nowSeconds();
    let posts = await all("community_posts", [["campus_id", campus], ["status", "published"]]);
    posts = posts.filter((post) => !post.hidden_by_report
      && (!post.expires_at || (secondsOf(post.expires_at) ?? 0) > now));
    if (selectedTab === "merchant") posts = posts.filter((post) => MERCHANT_TYPES.has(post.type));
    else if (selectedTab === "user") posts = posts.filter((post) => USER_TYPES.has(post.type));
    if (type) posts = posts.filter((post) => post.type === type);
    const term = String(q ?? "").trim().toLowerCase();
    if (term) posts = posts.filter((post) => String(post.title).toLowerCase().includes(term)
      || String(post.body).toLowerCase().includes(term));

    const bannedRows = await all("users", [["banned", true]]);
    const banned = new Set(bannedRows.map((user) => user.id));
    posts = posts.filter((post) => !banned.has(post.author_user_id));

    if (selectedTab === "following") {
      const follows = await all("community_follows", [["user_id", viewer.id]]);
      const userTargets = new Set(follows.filter((f) => f.target_type === "user").map((f) => f.target_id));
      const merchantTargets = new Set(follows.filter((f) => f.target_type === "merchant").map((f) => f.target_id));
      posts = posts.filter((post) => userTargets.has(post.author_user_id)
        || Boolean(post.merchant_id && merchantTargets.has(post.merchant_id)));
    }
    posts.sort((a, b) => (secondsOf(b.published_at) ?? secondsOf(b.created_at) ?? 0)
      - (secondsOf(a.published_at) ?? secondsOf(a.created_at) ?? 0));
    posts = posts.slice(0, 80);
    if (selectedTab === "recommend") {
      const selected = [];
      let merchantCount = 0;
      for (const post of posts) {
        if (MERCHANT_TYPES.has(post.type)) {
          if (merchantCount >= 9) continue;
          merchantCount += 1;
        }
        selected.push(post);
        if (selected.length >= 30) break;
      }
      posts = selected;
    } else {
      posts = posts.slice(0, 50);
    }
    const vendors = await loadVendors();
    const cache = { users: new Map(), merchants: new Map() };
    const views = await Promise.all(posts.map((post) => postView(post, viewer, vendors, { cache })));
    return { posts: views, nextCursor: null, serverTime, campusId: campus, tab: selectedTab };
  };

  const postDetail = async (postId, viewer = null) => {
    await expirePosts();
    const post = await one("community_posts", [["id", postId]]);
    if (!post) throw new CommunityProblem("帖子不存在", 404, "NOT_FOUND");
    const cache = { users: new Map(), merchants: new Map() };
    const canManage = await canManagePost(post, viewer, cache);
    const author = await userRow(post.author_user_id, cache);
    if (author?.banned && !canManage && !(viewer && viewer.id === author.id))
      throw new CommunityProblem("帖子不可见", 404, "NOT_FOUND");
    if (!canViewPost(post, viewer, canManage))
      throw new CommunityProblem("帖子不可见", 404, "NOT_FOUND");
    return { post: await postView(post, viewer, await loadVendors(), { includeComments: true, cache }) };
  };

  // Publishing --------------------------------------------------------
  const createPost = async (user, payload) => {
    if (!payload || typeof payload !== "object" || Array.isArray(payload))
      throw new CommunityProblem("请求内容不正确");
    const type = String(payload.type ?? "").trim();
    if (!hasOwn(COMMUNITY_TYPES, type)) throw new CommunityProblem("内容类型无效");
    const vendors = await loadVendors();
    const merchantType = MERCHANT_TYPES.has(type);
    let merchant = null;
    let vendor = null;
    let campusId;
    let vendorId;
    if (merchantType) {
      merchant = await merchantForUser(user.id);
      if (!merchant) throw new CommunityProblem("需要认证商家才能发布这类内容", 403, "MERCHANT_REQUIRED");
      vendorId = String(payload.vendorId || merchant.vendor_id || "").trim();
      if (vendorId !== merchant.vendor_id)
        throw new CommunityProblem("只能关联自己的店铺", 403, "VENDOR_DENIED");
      vendor = vendors.get(vendorId);
      if (!vendor) throw new CommunityProblem("关联店铺不存在");
      campusId = campusForVendor(vendorId) || merchant.campus_id;
    } else {
      campusId = String(payload.campusId ?? "") || (campuses[0]?.id ?? "");
      if (campuses.length && !hasOwn(campusById, campusId)) throw new CommunityProblem("请选择有效的学校");
      vendorId = String(payload.vendorId || "").trim() || null;
      if (vendorId) {
        vendor = vendors.get(vendorId);
        if (!vendor) throw new CommunityProblem("关联店铺不存在");
        const vendorCampus = campusForVendor(vendorId);
        if (vendorCampus && vendorCampus !== campusId) throw new CommunityProblem("店铺不属于当前学校");
      }
    }
    const body = String(payload.body ?? "").trim();
    if (textLength(body) < 1 || textLength(body) > 500) throw new CommunityProblem("正文需在 1–500 字之间");
    let title = String(payload.title ?? "").trim();
    if (!title) title = sliceText(body, 24);
    if (textLength(title) > 60) throw new CommunityProblem("标题不能超过 60 个字");
    const photoIds = payload.photoIds || [];
    if (!Array.isArray(photoIds) || photoIds.length > 9) throw new CommunityProblem("图片最多 9 张");
    const useVendorImage = Boolean(payload.useVendorImage) && merchantType && Boolean(vendor);
    let offer = null;
    let expiresAt = null;
    if (type === "merchant_offer") {
      const dealTitle = String(payload.dealTitle ?? "").trim();
      if (textLength(dealTitle) < 1 || textLength(dealTitle) > 20)
        throw new CommunityProblem("优惠内容需在 1–20 字之间");
      const price = payload.price;
      if (typeof price !== "number" || !Number.isInteger(price) || price < 0 || price > 999)
        throw new CommunityProblem("现价需为 0–999 的整数");
      let original = payload.originalPrice;
      if (original === null || original === undefined || original === "") original = null;
      else if (typeof original !== "number" || !Number.isInteger(original) || original < 0 || original > 999)
        throw new CommunityProblem("原价需为 0–999 的整数");
      if (original !== null && original <= price) throw new CommunityProblem("原价需高于现价");
      const rawFrom = payload.validFrom;
      const validFrom = parseMs(
        rawFrom === null || rawFrom === undefined || rawFrom === "" ? nowMs() : rawFrom,
        "开始时间",
      );
      const validUntil = parseMs(payload.validUntil, "结束时间");
      if (validUntil <= validFrom) throw new CommunityProblem("结束时间必须晚于开始时间");
      if (validUntil <= nowMs()) throw new CommunityProblem("优惠结束时间需晚于现在");
      let quota = payload.quotaPerDay;
      if (quota === null || quota === undefined || quota === "") quota = null;
      else if (typeof quota !== "number" || !Number.isInteger(quota) || quota < 1 || quota > 500)
        throw new CommunityProblem("每日限量需为 1–500 的整数");
      const usage = String(payload.usage ?? "").trim();
      if (textLength(usage) < 1 || textLength(usage) > 200)
        throw new CommunityProblem("使用说明需在 1–200 字之间");
      offer = {
        dealTitle, price, originalPrice: original,
        validFrom, validUntil, quotaPerDay: quota, usage,
      };
      expiresAt = iso(validUntil);
    }

    await assertCanWrite(user);
    const now = nowMs();
    const media = [];
    for (const photoValue of photoIds) {
      const photoId = String(photoValue);
      const photo = await one("photos", [["id", photoId], ["user_id", user.id]]);
      if (!photo) throw new CommunityProblem("图片无效或不属于当前账号");
      const used = await one("post_media", [["photo_id", photoId]]);
      if (used) throw new CommunityProblem("图片已被其他帖子使用");
      media.push({ photoId, url: `/api/uploads/${photo.id}` });
    }
    if (!media.length && useVendorImage) media.push({ photoId: null, url: vendor.image || "/food-fallback.svg" });
    if (type === "user_review" && !media.length) throw new CommunityProblem("晒图请至少上传 1 张照片");
    if ((type === "merchant_offer" || type === "merchant_new") && !media.length)
      throw new CommunityProblem("请上传 1 张封面图，或使用店铺封面");
    const flags = [];
    if (merchantType) {
      const published = await all("community_posts", [["merchant_id", merchant.id], ["status", "published"]]);
      if (published.length < 3) flags.push("new_merchant");
    }
    const joined = `${title}\n${body}`;
    const sensitive = SENSITIVE_TERMS.find((term) => joined.includes(term));
    if (sensitive) flags.push(`sensitive:${sensitive}`);
    if (offer && vendor?.price && offer.price < Number(vendor.price) * 0.5) flags.push("price_low");
    const riskLevel = flags.some((flag) => flag.startsWith("sensitive")) ? "high" : (flags.length ? "medium" : "none");
    const published = USER_TYPES.has(type) ? !sensitive : flags.length === 0;
    const status = published ? "published" : "pending";
    const postId = newId("p");
    await db.from("community_posts").insert({
      id: postId,
      author_user_id: user.id,
      merchant_id: merchant ? merchant.id : null,
      campus_id: campusId,
      vendor_id: vendorId,
      type,
      title,
      body,
      status,
      review_status: published ? "approved" : "pending",
      risk_level: riskLevel,
      risk_flags: flags,
      review_note: null,
      suggestion_status: null,
      merchant_reply: null,
      merchant_reply_at: null,
      hidden_by_report: false,
      want_count: 0,
      helpful_count: 0,
      comment_count: 0,
      report_count: 0,
      created_at: iso(now),
      updated_at: iso(now),
      published_at: published ? iso(now) : null,
      expires_at: expiresAt,
    });
    const cleanup = async () => {
      await db.from("post_offers").delete().eq("post_id", postId);
      await db.from("post_media").delete().eq("post_id", postId);
      await db.from("community_posts").delete().eq("id", postId);
    };
    for (let index = 0; index < media.length; index++) {
      const item = media[index];
      if (!item.photoId) {
        await db.from("post_media").insert({
          id: newId("pm"), post_id: postId, url: item.url, sort: index, photo_id: null,
        });
        continue;
      }
      const claimed = rows(await db.from("post_media").insertIfAbsent({
        id: newId("pm"), post_id: postId, url: item.url, sort: index, photo_id: item.photoId,
      }, { onConflict: "photo_id" }).select("id"));
      if (!claimed.length) {
        await cleanup();
        throw new CommunityProblem("图片已被其他帖子使用");
      }
    }
    if (offer) {
      const inserted = rows(await db.from("post_offers").insertIfAbsent({
        post_id: postId,
        deal_title: offer.dealTitle,
        price: offer.price,
        original_price: offer.originalPrice,
        valid_from: iso(offer.validFrom),
        valid_until: iso(offer.validUntil),
        quota_per_day: offer.quotaPerDay,
        usage: offer.usage,
      }, { onConflict: "post_id" }).select("post_id"));
      if (!inserted.length) {
        await cleanup();
        throw new CommunityProblem("这个帖子已经有优惠信息", 409, "OFFER_EXISTS");
      }
    }
    const profile = await userProfile(user.id);
    await audit(profile.nickname, "create_post", postId, `${type}:${status}`);
    const row = await one("community_posts", [["id", postId]]);
    return { post: await postView(row, user, vendors) };
  };

  const addComment = async (user, postId, payload) => {
    const body = String(payload?.body ?? "").trim();
    if (textLength(body) < 1 || textLength(body) > 300) throw new CommunityProblem("评论需在 1–300 字之间");
    const kind = String(payload?.kind ?? "comment");
    if (!["comment", "suggestion"].includes(kind)) throw new CommunityProblem("评论类型无效");
    await assertCanWrite(user);
    const post = await one("community_posts", [["id", postId]]);
    if (!post || post.status !== "published") throw new CommunityProblem("帖子不可评论", 404, "NOT_FOUND");
    const commentId = newId("c");
    const now = nowMs();
    await db.from("comments").insert({
      id: commentId,
      post_id: postId,
      author_user_id: user.id,
      kind,
      body,
      status: "published",
      suggestion_status: kind === "suggestion" ? "open" : null,
      merchant_reply: null,
      merchant_reply_at: null,
      hidden_by_report: false,
      helpful_count: 0,
      report_count: 0,
      created_at: iso(now),
      updated_at: iso(now),
    });
    const comments = await all("comments", [["post_id", postId]]);
    await db.from("community_posts").update({ comment_count: comments.length, updated_at: iso(now) }).eq("id", postId);
    const profile = await userProfile(user.id);
    await audit(profile.nickname, "create_comment", commentId, `${postId}:${kind}`);
    const row = await one("comments", [["id", commentId]]);
    return { comment: await commentView(row, user, await canManagePost(post, user), null) };
  };

  const replyComment = async (user, commentId, bodyValue) => {
    const body = String(bodyValue ?? "").trim();
    if (textLength(body) < 1 || textLength(body) > 300) throw new CommunityProblem("回复需在 1–300 字之间");
    await assertCanWrite(user);
    const comment = await one("comments", [["id", commentId]]);
    if (!comment) throw new CommunityProblem("评论不存在", 404, "NOT_FOUND");
    const post = await one("community_posts", [["id", comment.post_id]]);
    if (!post || !(await canManagePost(post, user)))
      throw new CommunityProblem("只有关联商家可以回复", 403, "MERCHANT_REQUIRED");
    let suggestionStatus = comment.suggestion_status;
    if (comment.kind === "suggestion" && suggestionStatus === "open") suggestionStatus = "responded";
    const now = nowMs();
    await db.from("comments").update({
      merchant_reply: body,
      merchant_reply_at: iso(now),
      suggestion_status: suggestionStatus,
      updated_at: iso(now),
    }).eq("id", commentId);
    const profile = await userProfile(user.id);
    await audit(profile.nickname, "reply_comment", commentId, null);
    const row = await one("comments", [["id", commentId]]);
    return { comment: await commentView(row, user, true, null) };
  };

  const setCommentSuggestion = async (user, commentId, status) => {
    if (!["responded", "adopted", "declined"].includes(status)) throw new CommunityProblem("建议状态无效");
    await assertCanWrite(user);
    const comment = await one("comments", [["id", commentId]]);
    if (!comment || comment.kind !== "suggestion") throw new CommunityProblem("建议不存在", 404, "NOT_FOUND");
    const post = await one("community_posts", [["id", comment.post_id]]);
    if (!post || !(await canManagePost(post, user)))
      throw new CommunityProblem("只有关联商家可以更新建议状态", 403, "MERCHANT_REQUIRED");
    await db.from("comments").update({ suggestion_status: status, updated_at: iso(nowMs()) }).eq("id", commentId);
    const profile = await userProfile(user.id);
    await audit(profile.nickname, "suggestion_status", commentId, status);
    const row = await one("comments", [["id", commentId]]);
    return { comment: await commentView(row, user, true, null) };
  };

  const replyPostSuggestion = async (user, postId, bodyValue) => {
    const body = String(bodyValue ?? "").trim();
    if (textLength(body) < 1 || textLength(body) > 300) throw new CommunityProblem("回复需在 1–300 字之间");
    await assertCanWrite(user);
    const post = await one("community_posts", [["id", postId]]);
    if (!post || post.type !== "user_suggestion") throw new CommunityProblem("建议不存在", 404, "NOT_FOUND");
    if (!(await canManagePost(post, user)))
      throw new CommunityProblem("只有关联商家可以回复", 403, "MERCHANT_REQUIRED");
    let status = post.suggestion_status;
    if (status === null || status === undefined || status === "" || status === "open") status = "responded";
    const now = nowMs();
    await db.from("community_posts").update({
      merchant_reply: body,
      merchant_reply_at: iso(now),
      suggestion_status: status,
      updated_at: iso(now),
    }).eq("id", postId);
    const profile = await userProfile(user.id);
    await audit(profile.nickname, "reply_suggestion_post", postId, null);
    const row = await one("community_posts", [["id", postId]]);
    return { post: await postView(row, user, await loadVendors()) };
  };

  const setPostSuggestion = async (user, postId, status) => {
    if (!["responded", "adopted", "declined"].includes(status)) throw new CommunityProblem("建议状态无效");
    await assertCanWrite(user);
    const post = await one("community_posts", [["id", postId]]);
    if (!post || post.type !== "user_suggestion") throw new CommunityProblem("建议不存在", 404, "NOT_FOUND");
    if (!(await canManagePost(post, user)))
      throw new CommunityProblem("只有关联商家可以更新建议状态", 403, "MERCHANT_REQUIRED");
    await db.from("community_posts").update({ suggestion_status: status, updated_at: iso(nowMs()) }).eq("id", postId);
    const profile = await userProfile(user.id);
    await audit(profile.nickname, "suggestion_post_status", postId, status);
    const row = await one("community_posts", [["id", postId]]);
    return { post: await postView(row, user, await loadVendors()) };
  };

  const react = async (user, targetType, targetId, kind) => {
    if (!["post", "comment"].includes(targetType)) throw new CommunityProblem("互动对象无效");
    if (!["want", "helpful"].includes(kind)) throw new CommunityProblem("互动类型无效");
    if (targetType === "comment" && kind !== "helpful") throw new CommunityProblem("评论只支持有用");
    await assertCanWrite(user);
    let table;
    let countColumn;
    let target;
    if (targetType === "post") {
      target = await one("community_posts", [["id", targetId]]);
      if (!target || target.status !== "published") throw new CommunityProblem("内容不存在", 404, "NOT_FOUND");
      if (await canManagePost(target, user))
        throw new CommunityProblem("不能给自己的商家内容投票", 403, "SELF_REACTION");
      table = "community_posts";
      countColumn = kind === "want" ? "want_count" : "helpful_count";
    } else {
      target = await one("comments", [["id", targetId]]);
      if (!target || target.status !== "published") throw new CommunityProblem("评论不存在", 404, "NOT_FOUND");
      const post = await one("community_posts", [["id", target.post_id]]);
      if (post && post.author_user_id === user.id && kind === "helpful")
        throw new CommunityProblem("不能给自己的评论点有用", 403, "SELF_REACTION");
      table = "comments";
      countColumn = "helpful_count";
    }
    const key = [["user_id", user.id], ["target_type", targetType], ["target_id", targetId], ["kind", kind]];
    const existing = await one("reactions", key);
    let active;
    if (existing) {
      await db.from("reactions").delete()
        .eq("user_id", user.id).eq("target_type", targetType)
        .eq("target_id", targetId).eq("kind", kind);
      active = false;
    } else {
      const inserted = rows(await db.from("reactions").insertIfAbsent({
        user_id: user.id, target_type: targetType, target_id: targetId, kind, created_at: iso(nowMs()),
      }, { onConflict: "user_id,target_type,target_id,kind" }).select("user_id"));
      active = inserted.length > 0;
    }
    const reactions = await all("reactions", [["target_type", targetType], ["target_id", targetId], ["kind", kind]]);
    const count = reactions.length;
    await db.from(table).update({ [countColumn]: count }).eq("id", targetId);
    return { active, count };
  };

  const reportContent = async (user, payload) => {
    const targetType = String(payload?.targetType ?? "");
    const targetId = String(payload?.targetId ?? "");
    const reason = String(payload?.reason ?? "");
    if (!["post", "comment"].includes(targetType)) throw new CommunityProblem("举报对象无效");
    if (!hasOwn(REPORT_REASONS, reason)) throw new CommunityProblem("举报原因无效");
    const priority = REPORT_PRIORITIES[reason];
    const detail = String(payload?.detail ?? "").trim().slice(0, 300) || null;
    const target = targetType === "post"
      ? await one("community_posts", [["id", targetId]])
      : await one("comments", [["id", targetId]]);
    if (!target || target.status !== "published") throw new CommunityProblem("举报对象不存在", 404, "NOT_FOUND");
    if (target.author_user_id === user.id) throw new CommunityProblem("不能举报自己的内容", 400, "SELF_REPORT");
    const now = nowMs();
    const reportId = newId("r");
    await db.from("reports").insert({
      id: reportId,
      reporter_user_id: user.id,
      target_type: targetType,
      target_id: targetId,
      reason,
      detail,
      priority,
      status: "open",
      resolution_note: null,
      created_at: iso(now),
      resolved_at: null,
    });
    const hide = priority === "P0" || priority === "P1";
    if (targetType === "post") {
      const reports = await all("reports", [["target_type", "post"], ["target_id", targetId]]);
      await db.from("community_posts").update({
        report_count: reports.length,
        hidden_by_report: hide ? true : Boolean(target.hidden_by_report),
      }).eq("id", targetId);
    } else {
      const reports = await all("reports", [["target_type", "comment"], ["target_id", targetId]]);
      await db.from("comments").update({
        report_count: reports.length,
        hidden_by_report: hide ? true : Boolean(target.hidden_by_report),
      }).eq("id", targetId);
      const postComments = await all("comments", [["post_id", target.post_id]]);
      const commentIds = new Set(postComments.map((row) => row.id));
      const postReports = await all("reports", [["target_type", "post"], ["target_id", target.post_id]]);
      const commentReports = await all("reports", [["target_type", "comment"]]);
      await db.from("community_posts").update({
        report_count: postReports.length + commentReports.filter((row) => commentIds.has(row.target_id)).length,
      }).eq("id", target.post_id);
    }
    const profile = await userProfile(user.id);
    await audit(profile.nickname, "report", reportId, `${targetType}:${reason}:${priority}`);
    return { report: { id: reportId, priority, reason }, hidden: hide };
  };

  const toggleFollow = async (user, targetType, targetId) => {
    if (!["merchant", "user"].includes(targetType)) throw new CommunityProblem("关注对象无效");
    await assertCanWrite(user);
    const followId = String(targetId ?? "");
    const target = targetType === "merchant"
      ? await one("merchant_accounts", [["id", followId]])
      : await userRow(followId);
    if (!target) throw new CommunityProblem("关注对象不存在", 404, "NOT_FOUND");
    if (targetType === "user" && followId === user.id)
      throw new CommunityProblem("不能关注自己", 400, "SELF_FOLLOW");
    const existing = await one("community_follows", [
      ["user_id", user.id], ["target_type", targetType], ["target_id", followId],
    ]);
    if (existing) {
      await db.from("community_follows").delete()
        .eq("user_id", user.id).eq("target_type", targetType).eq("target_id", followId);
      return { following: false };
    }
    await db.from("community_follows").insertIfAbsent({
      user_id: user.id, target_type: targetType, target_id: followId, created_at: iso(nowMs()),
    }, { onConflict: "user_id,target_type,target_id" });
    return { following: true };
  };

  // My community / appeals -------------------------------------------
  const myCommunity = async (user) => {
    const vendors = await loadVendors();
    const cache = { users: new Map(), merchants: new Map() };
    const ownPosts = await all("community_posts", [["author_user_id", user.id]]);
    ownPosts.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    const posts = [];
    for (const row of ownPosts) {
      const view = await postView(row, user, vendors, { cache });
      const actions = await all("moderation_actions", [["target_type", "post"], ["target_id", row.id], ["appealable", true]]);
      actions.sort((a, b) => Number(b.id) - Number(a.id));
      const action = actions[0] ?? null;
      let appeal = null;
      if (action) {
        const mine = await all("appeals", [["user_id", user.id]]);
        appeal = mine.find((row2) => String(row2.action_id) === String(action.id)) ?? null;
      }
      view.appealableActionId = action && !appeal ? Number(action.id) : null;
      view.appealStatus = appeal ? appeal.status : null;
      posts.push(view);
    }
    const wants = await all("reactions", [["user_id", user.id], ["target_type", "post"], ["kind", "want"]]);
    wants.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    const favorites = [];
    for (const want of wants) {
      const row = await one("community_posts", [["id", want.target_id]]);
      if (!row || row.status !== "published" || row.hidden_by_report) continue;
      favorites.push(await postView(row, user, vendors, { cache }));
    }
    const appealRows = await all("appeals", [["user_id", user.id]]);
    appealRows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    const actions = await all("moderation_actions");
    const actionById = new Map(actions.map((row) => [String(row.id), row]));
    const appeals = appealRows.map((row) => {
      const action = actionById.get(String(row.action_id)) ?? {};
      return {
        ...row,
        created_at: secondsOf(row.created_at),
        resolved_at: secondsOf(row.resolved_at),
        target_type: action.target_type ?? null,
        target_id: action.target_id ?? null,
        action: action.action ?? null,
        note: action.note ?? null,
      };
    });
    const merchant = await merchantForUser(user.id);
    return { posts, favorites, appeals, merchant: merchantRowView(merchant) };
  };

  const createAppeal = async (user, actionIdValue, reasonValue) => {
    const reason = String(reasonValue ?? "").trim();
    if (textLength(reason) < 1 || textLength(reason) > 300) throw new CommunityProblem("申诉说明需在 1–300 字之间");
    const numeric = typeof actionIdValue === "number"
      ? actionIdValue
      : (/^\d+$/.test(String(actionIdValue ?? "")) ? Number(actionIdValue) : NaN);
    if (!Number.isSafeInteger(numeric)) throw new CommunityProblem("申诉对象无效");
    const actions = await all("moderation_actions");
    const action = actions.find((row) => String(row.id) === String(numeric));
    if (!action || !action.appealable) throw new CommunityProblem("这条处理不可申诉", 404, "NOT_FOUND");
    if (nowSeconds() - (secondsOf(action.created_at) ?? 0) > 48 * 3600)
      throw new CommunityProblem("申诉时间已过（48 小时内可申诉）", 409, "APPEAL_WINDOW_CLOSED");
    const target = action.target_type === "post"
      ? await one("community_posts", [["id", action.target_id]])
      : await one("comments", [["id", action.target_id]]);
    if (!target || target.author_user_id !== user.id)
      throw new CommunityProblem("只能申诉自己的内容", 403, "FORBIDDEN");
    const existing = (await all("appeals", [["user_id", user.id]]))
      .find((row) => String(row.action_id) === String(numeric));
    if (existing) throw new CommunityProblem("已经提交过申诉", 409, "APPEAL_EXISTS");
    const appealId = newId("a");
    const inserted = rows(await db.from("appeals").insertIfAbsent({
      id: appealId,
      action_id: numeric,
      user_id: user.id,
      reason,
      status: "open",
      outcome_note: null,
      created_at: iso(nowMs()),
      resolved_at: null,
    }, { onConflict: "action_id,user_id" }).select("id"));
    if (!inserted.length) throw new CommunityProblem("已经提交过申诉", 409, "APPEAL_EXISTS");
    const profile = await userProfile(user.id);
    await audit(profile.nickname, "appeal", appealId, String(numeric));
    return { appeal: { id: appealId, actionId: numeric, status: "open" } };
  };

  // Admin -------------------------------------------------------------
  const adminOverview = async () => {
    const posts = await all("community_posts");
    const pending = posts.filter((row) => row.status === "pending").length;
    const published = posts.filter((row) => row.status === "published").length;
    const suggestionsAdopted = posts.filter((row) => row.type === "user_suggestion" && row.suggestion_status === "adopted").length;
    const reports = await all("reports");
    const openReports = reports.filter((row) => row.status === "open").length;
    const merchants = (await all("merchant_accounts")).filter((row) => row.status === "verified").length;
    const dayStart = new Date();
    dayStart.setHours(0, 0, 0, 0);
    const dayStartSeconds = dayStart.getTime() / 1000;
    const actions = await all("moderation_actions");
    const todayActions = actions.filter((row) => (secondsOf(row.created_at) ?? 0) >= dayStartSeconds).length;
    return {
      pending,
      openReports,
      merchants,
      todayActions,
      posts: published,
      suggestionsAdopted,
      serverTime: nowSeconds(),
    };
  };

  const adminQueue = async (status = "pending") => {
    const selected = QUEUE_STATUSES.has(status) ? status : "pending";
    const list = await all("community_posts", [["status", selected]]);
    list.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    const vendors = await loadVendors();
    const cache = { users: new Map(), merchants: new Map() };
    return { posts: await Promise.all(list.map((row) => postView(row, null, vendors, { includeEmail: true, cache }))) };
  };

  const adminReviewPost = async (postId, action, reason, note = null) => {
    if (!["approve", "changes", "author_only", "remove"].includes(action))
      throw new CommunityProblem("审核动作无效");
    const noteValue = note ?? null;
    const post = await one("community_posts", [["id", postId]]);
    if (!post) throw new CommunityProblem("帖子不存在", 404, "NOT_FOUND");
    const now = nowMs();
    let status;
    if (action === "approve") {
      await db.from("community_posts").update({
        status: "published",
        review_status: "approved",
        review_note: noteValue,
        published_at: post.published_at ?? iso(now),
        updated_at: iso(now),
        hidden_by_report: false,
      }).eq("id", postId);
      status = "published";
    } else {
      status = { changes: "needs_changes", author_only: "author_only", remove: "removed" }[action];
      await db.from("community_posts").update({
        status,
        review_status: "rejected",
        review_note: noteValue,
        updated_at: iso(now),
      }).eq("id", postId);
    }
    await insertNumericRow("moderation_actions", {
      target_type: "post",
      target_id: postId,
      action,
      reason_code: reason || action,
      note: noteValue,
      actor: "admin",
      appealable: action !== "approve",
      created_at: iso(now),
    });
    await audit("admin", `community_${action}`, postId, noteValue);
    const row = await one("community_posts", [["id", postId]]);
    return {
      post: await postView(row, null, await loadVendors(), { includeEmail: true }),
      status,
    };
  };

  const adminReports = async (status = "open") => {
    const selected = REPORT_STATUSES.has(status) ? status : "open";
    const order = { P0: 0, P1: 1, P2: 2, P3: 3 };
    const reports = await all("reports", [["status", selected]]);
    reports.sort((a, b) => ((order[a.priority] ?? 3) - (order[b.priority] ?? 3))
      || String(a.created_at).localeCompare(String(b.created_at)));
    const cache = { users: new Map() };
    const result = [];
    for (const row of reports) {
      let target = null;
      if (row.target_type === "post") {
        const post = await one("community_posts", [["id", row.target_id]]);
        if (post) target = { type: "post", id: post.id, title: post.title, status: post.status };
      } else {
        const comment = await one("comments", [["id", row.target_id]]);
        if (comment) {
          const post = await one("community_posts", [["id", comment.post_id]]);
          target = {
            type: "comment",
            id: comment.id,
            title: sliceText(comment.body, 80),
            status: comment.status,
            postId: comment.post_id,
            postTitle: post?.title ?? "",
          };
        }
      }
      const reporter = await userRow(row.reporter_user_id, cache);
      result.push({
        id: row.id,
        targetType: row.target_type,
        targetId: row.target_id,
        reason: row.reason,
        reasonLabel: reasonLabel(row.reason),
        detail: row.detail ?? null,
        priority: row.priority,
        status: row.status,
        createdAt: secondsOf(row.created_at),
        target,
        reporter: { nickname: reporter?.nickname ?? defaultNickname(reporter?.email), email: reporter?.email ?? "" },
      });
    }
    return { reports: result };
  };

  const adminResolveReport = async (reportId, action, note = null) => {
    if (!["dismiss", "remove"].includes(action)) throw new CommunityProblem("举报处置动作无效");
    const noteValue = note ?? null;
    const report = await one("reports", [["id", reportId]]);
    if (!report || report.status !== "open") throw new CommunityProblem("举报不存在或已处理", 404, "NOT_FOUND");
    const now = nowMs();
    let status;
    if (action === "remove") {
      if (report.target_type === "post") {
        await db.from("community_posts").update({ status: "removed", hidden_by_report: false, updated_at: iso(now) }).eq("id", report.target_id);
      } else {
        await db.from("comments").update({ status: "removed", hidden_by_report: false, updated_at: iso(now) }).eq("id", report.target_id);
      }
      await insertNumericRow("moderation_actions", {
        target_type: report.target_type,
        target_id: report.target_id,
        action: "report_remove",
        reason_code: report.reason,
        note: noteValue,
        actor: "admin",
        appealable: true,
        created_at: iso(now),
      });
      status = "resolved";
    } else {
      const sameTarget = await all("reports", [["target_type", report.target_type], ["target_id", report.target_id], ["status", "open"]]);
      const other = sameTarget.filter((row) => ["P0", "P1"].includes(row.priority) && row.id !== reportId);
      if (!other.length) {
        if (report.target_type === "post") {
          await db.from("community_posts").update({ hidden_by_report: false, updated_at: iso(now) }).eq("id", report.target_id);
        } else {
          await db.from("comments").update({ hidden_by_report: false, updated_at: iso(now) }).eq("id", report.target_id);
        }
      }
      status = "dismissed";
    }
    await db.from("reports").update({ status, resolution_note: noteValue, resolved_at: iso(now) }).eq("id", reportId);
    await audit("admin", `report_${action}`, reportId, noteValue);
    return { status };
  };

  const adminMerchants = async () => {
    const list = await all("merchant_accounts");
    list.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    const cache = { users: new Map() };
    const result = [];
    for (const row of list) {
      const owner = await userRow(row.owner_user_id, cache);
      result.push({
        ...merchantRowView(row),
        owner_email: owner?.email ?? "",
        owner_nickname: owner?.nickname ?? (owner ? defaultNickname(owner.email) : ""),
      });
    }
    return { merchants: result };
  };

  const adminSaveMerchant = async (emailValue, vendorIdValue, name = null) => {
    const address = normalizeEmail(emailValue);
    const vendor = catalog.find((item) => item?.id === String(vendorIdValue ?? "")) ?? null;
    if (!vendor) throw new CommunityProblem("店铺不存在");
    const now = nowMs();
    let user = await one("users", [["email", address]]);
    if (!user) {
      const created = {
        id: newId("u"), email: address, nickname: defaultNickname(address), created_at: iso(now),
      };
      await db.from("users").insertIfAbsent(created, { onConflict: "email" });
      user = await one("users", [["email", address]]);
    }
    const merchantId = merchantIdFor(vendor.id);
    const payload = {
      id: merchantId,
      vendor_id: vendor.id,
      campus_id: campusForVendor(vendor.id),
      name: sliceText(String(name || vendor.name || "商家"), 40),
      status: "verified",
      owner_user_id: user.id,
      created_at: iso(now),
      verified_at: iso(now),
    };
    const existing = await one("merchant_accounts", [["vendor_id", vendor.id]]);
    if (existing) {
      await db.from("merchant_accounts").update({
        name: payload.name,
        owner_user_id: payload.owner_user_id,
        status: "verified",
        verified_at: payload.verified_at,
      }).eq("vendor_id", vendor.id);
    } else {
      const inserted = rows(await db.from("merchant_accounts")
        .insertIfAbsent(payload, { onConflict: "vendor_id" }).select("id"));
      if (!inserted.length) {
        // A concurrent admin certified the vendor first; converge on verified.
        await db.from("merchant_accounts").update({
          name: payload.name,
          owner_user_id: payload.owner_user_id,
          status: "verified",
          verified_at: payload.verified_at,
        }).eq("vendor_id", vendor.id);
      }
    }
    await audit("admin", "verify_merchant", existing?.id ?? merchantId, address);
    const row = await one("merchant_accounts", [["vendor_id", vendor.id]]);
    return { merchant: merchantRowView(row) };
  };

  const adminSetMerchantStatus = async (merchantId, status) => {
    if (!MERCHANT_STATUSES.has(status)) throw new CommunityProblem("商家状态无效");
    const row = await one("merchant_accounts", [["id", merchantId]]);
    if (!row) throw new CommunityProblem("商家不存在", 404, "NOT_FOUND");
    await db.from("merchant_accounts").update({
      status,
      verified_at: status === "verified" ? iso(nowMs()) : row.verified_at,
    }).eq("id", merchantId);
    await audit("admin", `merchant_${status}`, merchantId, null);
    const updated = await one("merchant_accounts", [["id", merchantId]]);
    return { merchant: merchantRowView(updated) };
  };

  const adminAppeals = async (status = "open") => {
    const selected = APPEAL_STATUSES.has(status) ? status : "open";
    const appeals = await all("appeals", [["status", selected]]);
    appeals.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    const cache = { users: new Map() };
    const actions = await all("moderation_actions");
    const actionById = new Map(actions.map((row) => [String(row.id), row]));
    const result = [];
    for (const row of appeals) {
      const user = await userRow(row.user_id, cache);
      const action = actionById.get(String(row.action_id)) ?? {};
      result.push({
        ...row,
        created_at: secondsOf(row.created_at),
        resolved_at: secondsOf(row.resolved_at),
        user_email: user?.email ?? "",
        user_nickname: user?.nickname ?? (user ? defaultNickname(user.email) : ""),
        target_type: action.target_type ?? null,
        target_id: action.target_id ?? null,
        action: action.action ?? null,
        action_note: action.note ?? null,
        reason_code: action.reason_code ?? null,
      });
    }
    return { appeals: result };
  };

  const adminResolveAppeal = async (appealId, outcome, note = null) => {
    if (!["uphold", "overturn"].includes(outcome)) throw new CommunityProblem("申诉结果无效");
    const noteValue = note ?? null;
    const appeal = await one("appeals", [["id", appealId]]);
    if (!appeal || appeal.status !== "open") throw new CommunityProblem("申诉不存在或已处理", 404, "NOT_FOUND");
    const actions = await all("moderation_actions");
    const action = actions.find((row) => String(row.id) === String(appeal.action_id));
    if (!action) throw new CommunityProblem("处理记录不存在", 404, "NOT_FOUND");
    const now = nowMs();
    if (outcome === "overturn") {
      if (action.target_type === "post") {
        const post = await one("community_posts", [["id", action.target_id]]);
        if (post) {
          const expires = secondsOf(post.expires_at);
          const restore = expires !== null && expires < nowSeconds() ? "expired" : "published";
          await db.from("community_posts").update({
            status: restore,
            review_status: "approved",
            hidden_by_report: false,
            updated_at: iso(now),
          }).eq("id", post.id);
        }
      } else {
        await db.from("comments").update({
          status: "published",
          hidden_by_report: false,
          updated_at: iso(now),
        }).eq("id", action.target_id);
      }
    }
    await db.from("appeals").update({
      status: outcome === "overturn" ? "overturned" : "upheld",
      outcome_note: noteValue,
      resolved_at: iso(now),
    }).eq("id", appealId);
    await audit("admin", `appeal_${outcome}`, appealId, noteValue);
    return { status: outcome === "overturn" ? "overturned" : "upheld" };
  };

  const adminUsers = async (q = null) => {
    const term = String(q ?? "").trim().toLowerCase();
    const users = await all("users");
    const posts = await all("community_posts");
    const comments = await all("comments");
    const penalties = await all("user_penalties");
    const postCounts = new Map();
    const commentCounts = new Map();
    const lastPenalty = new Map();
    for (const post of posts) postCounts.set(post.author_user_id, (postCounts.get(post.author_user_id) ?? 0) + 1);
    for (const comment of comments) commentCounts.set(comment.author_user_id, (commentCounts.get(comment.author_user_id) ?? 0) + 1);
    for (const penalty of penalties) {
      const current = lastPenalty.get(penalty.user_id);
      const value = secondsOf(penalty.created_at);
      if (current === undefined || (value ?? 0) > current) lastPenalty.set(penalty.user_id, value);
    }
    const result = users
      .filter((row) => !term
        || String(row.email ?? "").toLowerCase().includes(term)
        || String(row.nickname ?? "").toLowerCase().includes(term))
      .map((row) => {
        const muted = secondsOf(row.muted_until);
        return {
          id: row.id,
          email: row.email,
          nickname: row.nickname || defaultNickname(row.email),
          banned: Boolean(row.banned),
          mutedUntil: muted && muted > nowSeconds() ? muted : 0,
          postCount: postCounts.get(row.id) ?? 0,
          commentCount: commentCounts.get(row.id) ?? 0,
          lastPenalty: lastPenalty.get(row.id) ?? null,
          _createdAt: String(row.created_at ?? ""),
        };
      });
    result.sort((a, b) => (b.postCount - a.postCount) || b._createdAt.localeCompare(a._createdAt));
    return { users: result.slice(0, 100).map(({ _createdAt, ...user }) => user) };
  };

  const adminUserPenalty = async (userId, action, daysValue = null, reason = null) => {
    if (!PENALTY_ACTIONS.has(action)) throw new CommunityProblem("处罚动作无效");
    let days = 7;
    if (daysValue !== null && daysValue !== undefined && daysValue !== "") {
      days = typeof daysValue === "number" ? daysValue : Number(String(daysValue));
      if (!Number.isInteger(days)) throw new CommunityProblem("禁言天数无效");
    }
    days = Math.min(30, Math.max(1, days));
    const user = await one("users", [["id", userId]]);
    if (!user) throw new CommunityProblem("用户不存在", 404, "NOT_FOUND");
    const now = nowMs();
    let until = EPOCH_ISO;
    if (action === "mute") {
      until = iso(now + days * 86400 * 1000);
      await db.from("users").update({ muted_until: until }).eq("id", userId);
    } else if (action === "ban") {
      await db.from("users").update({ banned: true, muted_until: EPOCH_ISO }).eq("id", userId);
    } else if (action === "unban") {
      await db.from("users").update({ banned: false, muted_until: EPOCH_ISO }).eq("id", userId);
    }
    await insertNumericRow("user_penalties", {
      user_id: userId,
      action,
      until,
      reason: reason ?? null,
      actor: "admin",
      created_at: iso(now),
    });
    await audit("admin", `user_${action}`, userId, reason ?? null);
    const row = await one("users", [["id", userId]]);
    const muted = secondsOf(row.muted_until);
    return {
      user: {
        id: row.id,
        email: row.email,
        nickname: row.nickname || defaultNickname(row.email),
        banned: Boolean(row.banned),
        mutedUntil: muted && muted > 0 ? muted : 0,
      },
    };
  };

  const adminAudit = async (limit = 120) => {
    const entries = await community.auditLog(limit);
    return entries.map((entry) => ({ ...entry, created_at: secondsOf(entry.created_at) }));
  };

  const myMerchant = async (user) => merchantRowView(await merchantForUser(user.id));

  return {
    rules: () => ({ ...FEED_RULES, rules: [...FEED_RULES.rules] }),
    feed,
    postDetail,
    createPost,
    addComment,
    replyComment,
    setCommentSuggestion,
    replyPostSuggestion,
    setPostSuggestion,
    react,
    reportContent,
    toggleFollow,
    myCommunity,
    createAppeal,
    myMerchant,
    adminOverview,
    adminQueue,
    adminReviewPost,
    adminReports,
    adminResolveReport,
    adminMerchants,
    adminSaveMerchant,
    adminSetMerchantStatus,
    adminAppeals,
    adminResolveAppeal,
    adminUsers,
    adminUserPenalty,
    adminAudit,
  };
}

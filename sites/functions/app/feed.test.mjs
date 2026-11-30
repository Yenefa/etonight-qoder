// Feed port acceptance tests: run the real Sites router + community auth +
// feed service against the in-memory managed-DB stand-in. No cloud calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import { application } from "./routes.mjs";
import { createFakeDatabase } from "./fake-db.mjs";
import { createCommunityService } from "./community.mjs";
import { createFeedService } from "./feed.mjs";

const catalog = [
  {
    id: "stall-13", name: "东门炸串", kind: "stall", category: "小吃", region: "东门夜市",
    price: 12, image: "/images/stall-13.jpg", locationLabel: "东门夜市 3 号",
    locationNote: "路口第二家", locationPrecision: "gate",
  },
  {
    id: "demo-001", name: "番茄牛腩面", kind: "canteen", category: "面食", region: "校园食堂",
    price: 16, image: "/images/demo-001.jpg", locationLabel: "一层 06 号窗口",
    locationPrecision: "building",
  },
];
const campuses = [{
  id: "zzist", name: "郑州科技学院", catalogIds: ["stall-13", "demo-001"],
  regions: ["东门夜市", "校园食堂"], categories: [{ name: "小吃" }, { name: "面食" }],
}];

const uniqueEmail = (label) => `${label}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}@example.com`;

async function setup({ feedEnabled = true } = {}) {
  const db = createFakeDatabase();
  const community = await createCommunityService({
    db, catalog, campuses, campaignsSeed: [], storage: null, sendMail: null,
    adminPasscode: "test-admin", devOtp: true,
  });
  const feed = feedEnabled ? createFeedService({ db, community, catalog, campuses }) : null;
  const app = application({ db, catalog, campuses, campaigns: [], community, ai: null, feed });
  const send = async (path, { method = "GET", token, admin, body, headers = {} } = {}) => {
    const requestHeaders = { ...headers };
    if (token) requestHeaders["x-community-token"] = token;
    if (admin) requestHeaders["x-admin-token"] = admin;
    if (body !== undefined) requestHeaders["content-type"] = "application/json";
    const response = await app(new Request(`http://localhost/functions/v1/app${path}`, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body)),
    }), "127.0.0.1");
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    return { status: response.status, data, text };
  };
  return { db, community, feed, app, send };
}

async function login(community, email) {
  const { devCode } = await community.requestCode(email);
  return community.verifyCode(email, devCode);
}
async function adminLogin(community) {
  return (await community.adminLogin("test-admin")).token;
}
async function addPhoto(db, userId) {
  const photoId = `p_${Math.random().toString(16).slice(2, 12)}`;
  await db.from("photos").insert({
    id: photoId, submission_id: null, user_id: userId, path: `community/${photoId}.jpg`,
    mime: "image/jpeg", size: 12, sha256: "a".repeat(64), created_at: new Date().toISOString(),
  });
  return photoId;
}
const pad = (n) => String(n).padStart(2, "0");
const localInput = (ms) => {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

test("feed routes are dark by default and answer 503 FEED_DISABLED", async () => {
  const { send } = await setup({ feedEnabled: false });
  for (const path of ["/api/community/feed", "/api/community/rules", "/api/admin/community/overview"]) {
    const response = await send(path);
    assert.equal(response.status, 503, path);
    assert.equal(response.data.code, "FEED_DISABLED", path);
  }
  const post = await send("/api/community/posts", { method: "POST", body: {} });
  assert.equal(post.status, 503);
  assert.equal(post.data.code, "FEED_DISABLED");
  assert.equal((await send("/api/health")).status, 200);
});

test("unauthenticated, malformed and oversized requests fail with stable codes", async () => {
  const { send, community } = await setup();
  const me = await send("/api/community/me");
  assert.equal(me.status, 401);
  assert.equal(me.data.code, "AUTH_REQUIRED");

  const admin = await send("/api/admin/community/overview");
  assert.equal(admin.status, 401);
  assert.equal(admin.data.code, "ADMIN_REQUIRED");

  const anonymousPost = await send("/api/community/posts", { method: "POST", body: {} });
  assert.equal(anonymousPost.status, 401);
  assert.equal(anonymousPost.data.code, "AUTH_REQUIRED");

  const alice = await login(community, uniqueEmail("alice"));
  assert.equal(alice.user.nickname, alice.user.email.split("@")[0].slice(0, 18));
  assert.equal(alice.user.mutedUntil, 0);
  assert.equal(alice.user.banned, false);
  const authMe = await send("/api/auth/me", { token: alice.token });
  assert.equal(authMe.status, 200);
  assert.equal(authMe.data.user.nickname, alice.user.nickname);
  assert.deepEqual(Object.keys(authMe.data.user).sort(), ["banned", "email", "id", "mutedUntil", "nickname"]);

  const { token } = alice;
  const invalidType = await send("/api/community/posts", { method: "POST", token, body: {} });
  assert.equal(invalidType.status, 400);
  assert.equal(invalidType.data.error, "内容类型无效");

  const malformed = await send("/api/community/posts", { method: "POST", token, body: "not-json" });
  assert.equal(malformed.status, 400);
  assert.equal(malformed.data.error, "请求内容不是有效 JSON");

  const arrayBody = await send("/api/community/posts", { method: "POST", token, body: [] });
  assert.equal(arrayBody.status, 400);
  assert.equal(arrayBody.data.error, "请求内容必须为对象");

  const oversized = await send("/api/community/posts", { method: "POST", token, body: `{"x":"${"a".repeat(9000)}"}` });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.data.error, "请求内容太大");

  const badTabType = await send("/api/community/feed?type=not-a-type");
  assert.equal(badTabType.status, 400);
  assert.equal(badTabType.data.error, "内容类型无效");

  const rules = await send("/api/community/rules");
  assert.equal(rules.status, 200);
  assert.equal(rules.data.version, "1.0");
  assert.equal(rules.data.rules.length, 7);
});

test("publishes a review post, lists it in feed and opens detail without leaking tokens", async () => {
  const { db, send, community } = await setup();
  const alice = await login(community, uniqueEmail("alice"));
  const photoId = await addPhoto(db, alice.user.id);
  const created = await send("/api/community/posts", {
    method: "POST", token: alice.token,
    body: {
      type: "user_review", campusId: "zzist", title: "第一次吃东门炸串",
      body: "现炸的，趁热最好吃。", photoIds: [photoId],
    },
  });
  assert.equal(created.status, 200);
  const post = created.data.post;
  assert.equal(post.status, "published");
  assert.equal(post.typeLabel, "同学晒图");
  assert.equal(post.author.nickname, alice.user.email.split("@")[0].slice(0, 18));
  assert.equal(post.media.length, 1);
  assert.equal(post.media[0].url, `/api/uploads/${photoId}`);
  assert.equal(post.viewer.isAuthor, true);

  const feed = await send("/api/community/feed");
  assert.equal(feed.status, 200);
  assert.equal(feed.data.campusId, "zzist");
  assert.equal(feed.data.tab, "recommend");
  assert.equal(feed.data.nextCursor, null);
  assert.equal(feed.data.posts.length, 1);
  assert.equal(feed.data.posts[0].id, post.id);
  assert.equal(feed.data.posts[0].viewer.wanted, false);
  assert.equal(feed.data.posts[0].viewer.isAuthor, false);

  const searchHit = await send(`/api/community/feed?q=${encodeURIComponent("炸串")}`);
  assert.equal(searchHit.data.posts.length, 1);
  const searchMiss = await send(`/api/community/feed?q=${encodeURIComponent("不存在的关键词")}`);
  assert.equal(searchMiss.data.posts.length, 0);

  const detail = await send(`/api/community/posts/${post.id}`);
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.data.post.comments, []);
  assert.equal(detail.data.post.id, post.id);

  const missing = await send("/api/community/posts/p_missing");
  assert.equal(missing.status, 404);
  assert.equal(missing.data.code, "NOT_FOUND");

  assert.equal(created.text.includes(alice.token), false);
  assert.equal(feed.text.includes(alice.token), false);
  assert.equal(JSON.stringify(db.tables).includes(alice.token), false);
});

test("comments, merchant suggestion replies and reaction toggles are authoritative", async () => {
  const { db, send, community } = await setup();
  const alice = await login(community, uniqueEmail("alice"));
  const boss = await login(community, uniqueEmail("boss"));
  const admin = await adminLogin(community);
  const suggestion = await send("/api/community/posts", {
    method: "POST", token: alice.token,
    body: {
      type: "user_suggestion", campusId: "zzist", vendorId: "stall-13",
      title: "希望多放点辣", body: "下次能不能加辣？",
    },
  });
  assert.equal(suggestion.status, 200);
  const postId = suggestion.data.post.id;
  assert.equal(suggestion.data.post.status, "published");
  assert.equal(suggestion.data.post.suggestionStatus, null);

  const merchant = await send("/api/admin/community/merchants", {
    method: "POST", admin,
    body: { email: boss.user.email, vendorId: "stall-13", name: "东门炸串" },
  });
  assert.equal(merchant.status, 200);
  assert.equal(merchant.data.merchant.status, "verified");
  assert.equal(merchant.data.merchant.vendor_id, "stall-13");

  const mine = await send("/api/community/merchant", { token: boss.token });
  assert.equal(mine.status, 200);
  assert.equal(mine.data.merchant.vendor_id, "stall-13");

  const replyPost = await send(`/api/community/posts/${postId}/reply`, {
    method: "POST", token: boss.token, body: { body: "收到，明天加辣。" },
  });
  assert.equal(replyPost.status, 200);
  assert.equal(replyPost.data.post.merchantReply, "收到，明天加辣。");
  assert.equal(replyPost.data.post.suggestionStatus, "responded");
  assert.equal(replyPost.data.post.viewer.canSetSuggestion, true);

  const adopted = await send(`/api/community/posts/${postId}/suggestion-status`, {
    method: "POST", token: boss.token, body: { status: "adopted" },
  });
  assert.equal(adopted.status, 200);
  assert.equal(adopted.data.post.suggestionStatus, "adopted");

  const comment = await send(`/api/community/posts/${postId}/comments`, {
    method: "POST", token: alice.token, body: { body: "谢谢老板！", kind: "suggestion" },
  });
  assert.equal(comment.status, 200);
  assert.equal(comment.data.comment.kind, "suggestion");
  assert.equal(comment.data.comment.suggestionStatus, "open");
  const commentId = comment.data.comment.id;

  const replied = await send(`/api/community/comments/${commentId}/reply`, {
    method: "POST", token: boss.token, body: { body: "不客气。" },
  });
  assert.equal(replied.status, 200);
  assert.equal(replied.data.comment.suggestionStatus, "responded");
  assert.equal(replied.data.comment.canReply, true);

  const declined = await send(`/api/community/comments/${commentId}/status`, {
    method: "POST", token: boss.token, body: { status: "declined" },
  });
  assert.equal(declined.status, 200);
  assert.equal(declined.data.comment.suggestionStatus, "declined");

  const firstHelpful = await send(`/api/community/comments/${commentId}/react`, {
    method: "POST", token: boss.token, body: { kind: "helpful" },
  });
  assert.deepEqual(firstHelpful.data, { active: true, count: 1 });
  const secondHelpful = await send(`/api/community/comments/${commentId}/react`, {
    method: "POST", token: boss.token, body: { kind: "helpful" },
  });
  assert.deepEqual(secondHelpful.data, { active: false, count: 0 });
  assert.equal(db.tables.reactions.length, 0);

  const firstWant = await send(`/api/community/posts/${postId}/react`, {
    method: "POST", token: alice.token, body: { kind: "want" },
  });
  assert.deepEqual(firstWant.data, { active: true, count: 1 });
  const secondWant = await send(`/api/community/posts/${postId}/react`, {
    method: "POST", token: alice.token, body: { kind: "want" },
  });
  assert.deepEqual(secondWant.data, { active: false, count: 0 });
  assert.equal(db.tables.community_posts.find((row) => row.id === postId).want_count, 0);

  const selfReaction = await send(`/api/community/posts/${postId}/react`, {
    method: "POST", token: boss.token, body: { kind: "want" },
  });
  assert.equal(selfReaction.status, 403);
  assert.equal(selfReaction.data.code, "SELF_REACTION");

  const otherSuggestion = await send("/api/community/posts", {
    method: "POST", token: alice.token,
    body: {
      type: "user_suggestion", campusId: "zzist", vendorId: "demo-001",
      body: "食堂能不能多加点青菜？",
    },
  });
  const foreignReply = await send(`/api/community/posts/${otherSuggestion.data.post.id}/reply`, {
    method: "POST", token: boss.token, body: { body: "我不相关。" },
  });
  assert.equal(foreignReply.status, 403);
  assert.equal(foreignReply.data.code, "MERCHANT_REQUIRED");

  const detail = await send(`/api/community/posts/${postId}`, { token: boss.token });
  assert.equal(detail.data.post.commentCount, 1);
  assert.equal(detail.data.post.comments.length, 1);
  assert.equal(detail.data.post.comments[0].canSetSuggestion, true);
});

test("P1 reports hide content immediately and admin resolution restores or removes it", async () => {
  const { send, community } = await setup();
  const alice = await login(community, uniqueEmail("alice"));
  const bob = await login(community, uniqueEmail("bob"));
  const admin = await adminLogin(community);
  const created = await send("/api/community/posts", {
    method: "POST", token: alice.token,
    body: { type: "user_ask", campusId: "zzist", body: "谁家夜宵开到十一点？" },
  });
  const postId = created.data.post.id;

  const selfReport = await send("/api/community/reports", {
    method: "POST", token: alice.token,
    body: { targetType: "post", targetId: postId, reason: "other" },
  });
  assert.equal(selfReport.status, 400);
  assert.equal(selfReport.data.code, "SELF_REPORT");

  const report = await send("/api/community/reports", {
    method: "POST", token: bob.token,
    body: { targetType: "post", targetId: postId, reason: "privacy", detail: "疑似泄露宿舍号" },
  });
  assert.equal(report.status, 200);
  assert.equal(report.data.hidden, true);
  assert.equal(report.data.report.priority, "P1");
  assert.equal(report.data.report.reason, "privacy");

  assert.equal((await send("/api/community/feed")).data.posts.length, 0);
  assert.equal((await send(`/api/community/posts/${postId}`)).status, 404);
  const ownView = await send(`/api/community/posts/${postId}`, { token: alice.token });
  assert.equal(ownView.status, 200);
  assert.equal(ownView.data.post.status, "published");

  const secondReport = await send("/api/community/reports", {
    method: "POST", token: bob.token,
    body: { targetType: "post", targetId: postId, reason: "fraud" },
  });
  assert.equal(secondReport.data.hidden, true);

  const reports = await send("/api/admin/community/reports?status=open", { admin });
  assert.equal(reports.status, 200);
  assert.equal(reports.data.reports.length, 2);
  assert.equal(reports.data.reports[0].priority, "P1");
  assert.equal(reports.data.reports[0].reasonLabel, "隐私泄露");
  assert.equal(reports.data.reports[0].target.title, "谁家夜宵开到十一点？");

  const dismissedOne = await send(`/api/admin/community/reports/${report.data.report.id}/resolve`, {
    method: "POST", admin, body: { action: "dismiss", note: "复核后未见隐私信息" },
  });
  assert.equal(dismissedOne.status, 200);
  assert.equal(dismissedOne.data.status, "dismissed");
  assert.equal((await send(`/api/community/posts/${postId}`)).status, 404);
  assert.equal((await send("/api/community/feed")).data.posts.length, 0);

  const dismissedBoth = await send(`/api/admin/community/reports/${secondReport.data.report.id}/resolve`, {
    method: "POST", admin, body: { action: "dismiss", note: "同样驳回" },
  });
  assert.equal(dismissedBoth.data.status, "dismissed");
  assert.equal((await send(`/api/community/posts/${postId}`)).status, 200);
  assert.equal((await send("/api/community/feed")).data.posts.length, 1);

  const spam = await send("/api/community/reports", {
    method: "POST", token: bob.token,
    body: { targetType: "post", targetId: postId, reason: "spam" },
  });
  assert.equal(spam.data.hidden, false);
  assert.equal((await send(`/api/community/posts/${postId}`)).status, 200);

  const removed = await send(`/api/admin/community/reports/${spam.data.report.id}/resolve`, {
    method: "POST", admin, body: { action: "remove", note: "违反社区公约" },
  });
  assert.equal(removed.data.status, "resolved");
  assert.equal((await send(`/api/community/posts/${postId}`)).status, 404);
});

test("a merchant offer queues for review and publishes into the merchant feed", async () => {
  const { db, send, community } = await setup();
  const boss = await login(community, uniqueEmail("boss"));
  const plain = await login(community, uniqueEmail("plain"));
  const admin = await adminLogin(community);
  const merchant = await send("/api/admin/community/merchants", {
    method: "POST", admin,
    body: { email: boss.user.email, vendorId: "stall-13" },
  });
  assert.equal(merchant.status, 200);

  const notMerchant = await send("/api/community/posts", {
    method: "POST", token: plain.token,
    body: {
      type: "merchant_offer", campusId: "zzist", dealTitle: "第二份半价", price: 8,
      validFrom: localInput(Date.now()), validUntil: localInput(Date.now() + 2 * 3600_000),
      usage: "到店出示本帖。",
    },
  });
  assert.equal(notMerchant.status, 403);
  assert.equal(notMerchant.data.code, "MERCHANT_REQUIRED");

  const wrongVendor = await send("/api/community/posts", {
    method: "POST", token: boss.token,
    body: {
      type: "merchant_offer", campusId: "zzist", vendorId: "demo-001", dealTitle: "第二份半价",
      price: 8, validFrom: localInput(Date.now()), validUntil: localInput(Date.now() + 2 * 3600_000),
      usage: "到店出示本帖。",
    },
  });
  assert.equal(wrongVendor.status, 403);
  assert.equal(wrongVendor.data.code, "VENDOR_DENIED");

  const offerBody = {
    type: "merchant_offer", vendorId: "stall-13", title: "今晚炸串优惠",
    body: "第二份半价，卖完收摊。", dealTitle: "第二份半价", price: 8,
    originalPrice: 12, validFrom: localInput(Date.now()), validUntil: localInput(Date.now() + 2 * 3600_000),
    quotaPerDay: 30, usage: "到店出示本帖；每天限 30 份。", useVendorImage: true,
  };
  const created = await send("/api/community/posts", { method: "POST", token: boss.token, body: offerBody });
  assert.equal(created.status, 200);
  assert.equal(created.data.post.status, "pending");
  assert.deepEqual(created.data.post.riskFlags, ["new_merchant"]);
  assert.equal(created.data.post.reviewStatus, "pending");
  assert.equal(created.data.post.media[0].url, "/images/stall-13.jpg");
  const postId = created.data.post.id;

  assert.equal((await send("/api/community/feed?tab=merchant")).data.posts.length, 0);
  const queue = await send("/api/admin/community/queue?status=pending", { admin });
  assert.equal(queue.status, 200);
  assert.equal(queue.data.posts.length, 1);
  assert.equal(queue.data.posts[0].author.email, boss.user.email);
  assert.equal(queue.data.posts[0].merchant.name, "东门炸串");
  const queueAlias = await send("/api/admin/community/posts?status=pending", { admin });
  assert.equal(queueAlias.data.posts.length, 1);
  const merchants = await send("/api/admin/community/merchants", { admin });
  assert.equal(merchants.data.merchants.length, 1);
  assert.equal(merchants.data.merchants[0].owner_email, boss.user.email);
  assert.equal(merchants.data.merchants[0].vendor_id, "stall-13");

  const overview = await send("/api/admin/community/overview", { admin });
  assert.equal(overview.data.pending, 1);
  assert.equal(overview.data.merchants, 1);

  const approved = await send(`/api/admin/community/posts/${postId}/review`, {
    method: "POST", admin, body: { action: "approve", reason: "approve", note: "资料核实通过" },
  });
  assert.equal(approved.status, 200);
  assert.equal(approved.data.status, "published");
  assert.equal(approved.data.post.status, "published");
  assert.equal(approved.data.post.reviewNote, "资料核实通过");
  assert.equal(approved.data.post.merchant.status, "verified");

  const merchantFeed = await send("/api/community/feed?tab=merchant");
  assert.equal(merchantFeed.data.posts.length, 1);
  const offer = merchantFeed.data.posts[0].offer;
  assert.equal(offer.dealTitle, "第二份半价");
  assert.equal(offer.price, 8);
  assert.equal(offer.originalPrice, 12);
  assert.equal(offer.quotaPerDay, 30);
  assert.ok(offer.validFrom > 0 && offer.validUntil > offer.validFrom);

  const afterOverview = await send("/api/admin/community/overview", { admin });
  assert.equal(afterOverview.data.pending, 0);
  assert.equal(afterOverview.data.posts, 1);
  assert.equal(afterOverview.data.todayActions, 1);

  await db.from("community_posts").update({
    expires_at: new Date(Date.now() - 60_000).toISOString(),
  }).eq("id", postId);
  assert.equal((await send("/api/community/feed?tab=merchant")).data.posts.length, 0);
  assert.equal(db.tables.community_posts.find((row) => row.id === postId).status, "expired");

  const badPrice = await send("/api/community/posts", {
    method: "POST", token: boss.token, body: { ...offerBody, price: 1000 },
  });
  assert.equal(badPrice.status, 400);
  assert.equal(badPrice.data.error, "现价需为 0–999 的整数");

  const badWindow = await send("/api/community/posts", {
    method: "POST", token: boss.token,
    body: {
      ...offerBody, validFrom: localInput(Date.now() + 2 * 3600_000),
      validUntil: localInput(Date.now() + 3600_000),
    },
  });
  assert.equal(badWindow.status, 400);
  assert.equal(badWindow.data.error, "结束时间必须晚于开始时间");

  const reviewWithoutPhoto = await send("/api/community/posts", {
    method: "POST", token: plain.token,
    body: { type: "user_review", campusId: "zzist", body: "只写字不配图" },
  });
  assert.equal(reviewWithoutPhoto.status, 400);
  assert.equal(reviewWithoutPhoto.data.error, "晒图请至少上传 1 张照片");

  const suspended = await send(`/api/admin/community/merchants/${merchant.data.merchant.id}/status`, {
    method: "POST", admin, body: { status: "suspended" },
  });
  assert.equal(suspended.data.merchant.status, "suspended");
  const blocked = await send("/api/community/posts", { method: "POST", token: boss.token, body: offerBody });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.code, "MERCHANT_REQUIRED");
});

test("penalties block writes, hide the author's posts and are recorded in audit", async () => {
  const { db, send, community } = await setup();
  const alice = await login(community, uniqueEmail("alice"));
  const admin = await adminLogin(community);
  const created = await send("/api/community/posts", {
    method: "POST", token: alice.token,
    body: { type: "user_ask", campusId: "zzist", body: "有没有推荐的早餐？" },
  });
  const postId = created.data.post.id;

  const muted = await send(`/api/admin/community/users/${alice.user.id}/penalty`, {
    method: "POST", admin, body: { action: "mute", days: 7, reason: "刷屏" },
  });
  assert.equal(muted.status, 200);
  assert.ok(muted.data.user.mutedUntil > Date.now() / 1000);

  const mutedPost = await send("/api/community/posts", {
    method: "POST", token: alice.token,
    body: { type: "user_ask", campusId: "zzist", body: "还能发吗？" },
  });
  assert.equal(mutedPost.status, 429);
  assert.equal(mutedPost.data.code, "USER_MUTED");
  const mutedComment = await send(`/api/community/posts/${postId}/comments`, {
    method: "POST", token: alice.token, body: { body: "还能评论吗？" },
  });
  assert.equal(mutedComment.status, 429);

  const banned = await send(`/api/admin/community/users/${alice.user.id}/penalty`, {
    method: "POST", admin, body: { action: "ban", reason: "严重违规" },
  });
  assert.equal(banned.data.user.banned, true);
  const bannedPost = await send("/api/community/posts", {
    method: "POST", token: alice.token,
    body: { type: "user_ask", campusId: "zzist", body: "解封了吗？" },
  });
  assert.equal(bannedPost.status, 403);
  assert.equal(bannedPost.data.code, "USER_BANNED");
  const bannedFollow = await send("/api/community/follows", {
    method: "POST", token: alice.token, body: { targetType: "user", targetId: alice.user.id },
  });
  assert.equal(bannedFollow.status, 403);

  assert.equal((await send("/api/community/feed")).data.posts.length, 0);
  assert.equal((await send(`/api/community/posts/${postId}`)).status, 404);
  const selfView = await send(`/api/community/posts/${postId}`, { token: alice.token });
  assert.equal(selfView.status, 200);

  const users = await send("/api/admin/community/users?q=alice", { admin });
  assert.equal(users.status, 200);
  const row = users.data.users.find((user) => user.id === alice.user.id);
  assert.equal(row.banned, true);
  assert.equal(row.postCount, 1);
  assert.ok(row.lastPenalty > 0);

  const unbanned = await send(`/api/admin/community/users/${alice.user.id}/penalty`, {
    method: "POST", admin, body: { action: "unban" },
  });
  assert.equal(unbanned.data.user.banned, false);
  assert.equal(unbanned.data.user.mutedUntil, 0);
  const allowed = await send("/api/community/posts", {
    method: "POST", token: alice.token,
    body: { type: "user_ask", campusId: "zzist", body: "回来了。" },
  });
  assert.equal(allowed.status, 200);

  const invalidAction = await send(`/api/admin/community/users/${alice.user.id}/penalty`, {
    method: "POST", admin, body: { action: "explode" },
  });
  assert.equal(invalidAction.status, 400);
  assert.equal(invalidAction.data.error, "处罚动作无效");

  const audit = await send("/api/admin/community/audit?limit=20", { admin });
  assert.equal(audit.status, 200);
  assert.ok(audit.data.entries.some((entry) => entry.action === "user_ban"));
  assert.ok(audit.data.entries.every((entry) => typeof entry.created_at === "number"));
  assert.equal(JSON.stringify(audit.data).includes(alice.token), false);
  assert.equal(JSON.stringify(db.tables).includes(alice.token), false);
});

test("removed content can be appealed once within 48 hours and restored by another admin", async () => {
  const { db, send, community } = await setup();
  const alice = await login(community, uniqueEmail("alice"));
  const bob = await login(community, uniqueEmail("bob"));
  const admin = await adminLogin(community);
  const created = await send("/api/community/posts", {
    method: "POST", token: alice.token,
    body: { type: "user_ask", campusId: "zzist", body: "这条会被误删吗？" },
  });
  const postId = created.data.post.id;

  const removed = await send(`/api/admin/community/posts/${postId}/review`, {
    method: "POST", admin, body: { action: "remove", reason: "spam", note: "疑似广告" },
  });
  assert.equal(removed.data.status, "removed");

  const mine = await send("/api/community/me", { token: alice.token });
  assert.equal(mine.status, 200);
  const myPost = mine.data.posts.find((post) => post.id === postId);
  assert.equal(typeof myPost.appealableActionId, "number");
  assert.equal(myPost.appealStatus, null);

  const appeal = await send("/api/community/appeals", {
    method: "POST", token: alice.token,
    body: { actionId: myPost.appealableActionId, reason: "这是正常提问，不是广告" },
  });
  assert.equal(appeal.status, 200);
  assert.equal(appeal.data.appeal.status, "open");
  assert.equal(appeal.data.appeal.actionId, myPost.appealableActionId);

  const duplicate = await send("/api/community/appeals", {
    method: "POST", token: alice.token,
    body: { actionId: myPost.appealableActionId, reason: "再申诉一次" },
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.data.code, "APPEAL_EXISTS");

  const foreign = await send("/api/community/appeals", {
    method: "POST", token: bob.token,
    body: { actionId: myPost.appealableActionId, reason: "我来替他申诉" },
  });
  assert.equal(foreign.status, 403);
  assert.equal(foreign.data.code, "FORBIDDEN");

  const appeals = await send("/api/admin/community/appeals?status=open", { admin });
  assert.equal(appeals.status, 200);
  assert.equal(appeals.data.appeals.length, 1);
  assert.equal(appeals.data.appeals[0].user_email, alice.user.email);
  assert.equal(appeals.data.appeals[0].action, "remove");

  const overturned = await send(`/api/admin/community/appeals/${appeal.data.appeal.id}/resolve`, {
    method: "POST", admin, body: { outcome: "overturn", note: "复核后恢复展示" },
  });
  assert.equal(overturned.status, 200);
  assert.equal(overturned.data.status, "overturned");
  assert.equal((await send("/api/community/feed")).data.posts.length, 1);
  const after = await send("/api/community/me", { token: alice.token });
  assert.equal(after.data.posts.find((post) => post.id === postId).appealStatus, "overturned");

  const removedAgain = await send(`/api/admin/community/posts/${postId}/review`, {
    method: "POST", admin, body: { action: "remove", reason: "spam" },
  });
  assert.equal(removedAgain.data.status, "removed");
  const latest = [...db.tables.moderation_actions]
    .filter((action) => action.target_id === postId && action.action === "remove")
    .sort((a, b) => Number(b.id) - Number(a.id))[0];
  await db.from("moderation_actions").update({
    created_at: new Date(Date.now() - 3 * 24 * 3600_000).toISOString(),
  }).eq("id", latest.id);
  const late = await send("/api/community/appeals", {
    method: "POST", token: alice.token,
    body: { actionId: latest.id, reason: "过期申诉" },
  });
  assert.equal(late.status, 409);
  assert.equal(late.data.code, "APPEAL_WINDOW_CLOSED");
});

test("following tab and report-count targeting keep viewer-specific state server-side", async () => {
  const { send, community } = await setup();
  const alice = await login(community, uniqueEmail("alice"));
  const bob = await login(community, uniqueEmail("bob"));
  const created = await send("/api/community/posts", {
    method: "POST", token: alice.token,
    body: { type: "user_ask", campusId: "zzist", body: "有人拼饭吗？" },
  });
  const postId = created.data.post.id;

  const anonymous = await send("/api/community/feed?tab=following");
  assert.equal(anonymous.status, 200);
  assert.deepEqual(anonymous.data.posts, []);

  const selfFollow = await send("/api/community/follows", {
    method: "POST", token: bob.token, body: { targetType: "user", targetId: bob.user.id },
  });
  assert.equal(selfFollow.status, 400);
  assert.equal(selfFollow.data.code, "SELF_FOLLOW");

  const follow = await send("/api/community/follows", {
    method: "POST", token: bob.token, body: { targetType: "user", targetId: alice.user.id },
  });
  assert.deepEqual(follow.data, { following: true });
  const followingFeed = await send("/api/community/feed?tab=following", { token: bob.token });
  assert.equal(followingFeed.data.tab, "following");
  assert.equal(followingFeed.data.posts.length, 1);
  assert.equal(followingFeed.data.posts[0].viewer.following, true);
  assert.equal(followingFeed.data.posts[0].id, postId);

  const unfollow = await send("/api/community/follows", {
    method: "POST", token: bob.token, body: { targetType: "user", targetId: alice.user.id },
  });
  assert.deepEqual(unfollow.data, { following: false });
  assert.equal((await send("/api/community/feed?tab=following", { token: bob.token })).data.posts.length, 0);

  const comment = await send(`/api/community/posts/${postId}/comments`, {
    method: "POST", token: bob.token, body: { body: "我也在找饭搭子" },
  });
  const report = await send("/api/community/reports", {
    method: "POST", token: alice.token,
    body: { targetType: "comment", targetId: comment.data.comment.id, reason: "harassment" },
  });
  assert.equal(report.data.hidden, true);
  const hiddenAnonymous = await send(`/api/community/posts/${postId}`);
  assert.equal(hiddenAnonymous.data.post.commentCount, 1);
  assert.equal(hiddenAnonymous.data.post.comments.length, 0);
  const hiddenForAuthor = await send(`/api/community/posts/${postId}`, { token: bob.token });
  assert.equal(hiddenForAuthor.data.post.comments.length, 1);
  assert.equal(hiddenForAuthor.data.post.comments[0].id, comment.data.comment.id);

  const feed = await send("/api/community/feed", { token: alice.token });
  assert.equal(feed.data.posts[0].commentCount, 1);
  assert.equal(feed.data.posts[0].latestComment, null);
});

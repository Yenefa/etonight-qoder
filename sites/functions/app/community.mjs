// Community backend for the Qoder Sites function: email OTP, sessions, store
// submissions, photos (Storage), points ledger, admin review and campaigns.
// Mirrors server/community.py. The managed database has no transactions, so every
// state change is a single conditional write or a unique-key insert.
const POINTS_PER_STORE = 50;
const OTP_TTL_SECONDS = 300;
const OTP_RESEND_SECONDS = 60;
const OTP_DAILY_LIMIT = 5;
const OTP_ATTEMPT_LIMIT = 5;
const USER_SESSION_DAYS = 30;
const MAX_PHOTO_BYTES = 1_500_000;
const PHOTO_TYPES = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class CommunityProblem extends Error {
  constructor(message, status = 400, code = "INVALID_REQUEST") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const iso = (ms) => new Date(ms).toISOString();
const nowMs = () => Date.now();
const seconds = (isoText) => Math.floor(Date.parse(isoText) / 1000);
const hex = (bytes) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
const token = () => hex(24);
const id = (prefix) => `${prefix}_${hex(8)}`;

async function hash(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const normalizeName = (value) =>
  String(value ?? "").toLowerCase().replace(/[\s·・,，。.()（）\-_/\\]/g, "");
const defaultNickname = (emailValue) => {
  const local = String(emailValue ?? "").split("@")[0].trim();
  const cleaned = local.replace(/[^0-9A-Za-z\u4e00-\u9fff_-]+/g, "");
  return [...cleaned].slice(0, 18).join("") || "同学";
};
// Mirrors server/community.py user_from_token/verify_code. Only an active mute is
// exposed; the Sites column defaults to now() for accounts that were never muted.
const userProfile = (user) => {
  const mutedMs = Date.parse(String(user.muted_until ?? ""));
  const muted = Number.isFinite(mutedMs) && mutedMs / 1000 > Date.now() / 1000 ? mutedMs / 1000 : 0;
  return {
    id: user.id,
    email: user.email,
    nickname: user.nickname || defaultNickname(user.email),
    mutedUntil: muted,
    banned: Boolean(user.banned),
  };
};

function haversineMeters(lat1, lng1, lat2, lng2) {
  const rad = (d) => (d * Math.PI) / 180;
  const R = 6371000;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export async function createCommunityService({
  db, catalog = [], campuses = [], campaignsSeed = [],
  storage = null, sendMail = null, adminPasscode = null, devOtp = false,
}) {
  const campusById = Object.fromEntries(campuses.filter((c) => c?.id).map((c) => [c.id, c]));
  const rows = (result) => {
    if (result?.error)
      throw new CommunityProblem(result.error.message ?? "服务暂时忙", result.error.status ?? 500, result.error.code ?? "SERVER_ERROR");
    return result?.data ?? [];
  };
  const all = async (table, predicates = []) => {
    let q = db.from(table).select("*");
    for (const [k, v] of predicates) q = v === null ? q.is(k, null) : q.eq(k, v);
    return rows(await q);
  };
  const one = async (table, predicates) => (await all(table, predicates))[0] ?? null;

  const email = (value) => {
    const text = String(value ?? "").trim().toLowerCase();
    if (!EMAIL_RE.test(text) || text.length > 120)
      throw new CommunityProblem("请输入有效的邮箱地址");
    return text;
  };
  const audit = async (actor, action, target = null, detail = null) => {
    await db.from("audit_log").insert({ id: id("a"), actor, action, target, detail, created_at: iso(nowMs()) });
  };

  // OTP ---------------------------------------------------------------
  const requestCode = async (emailValue) => {
    const address = email(emailValue);
    const now = nowMs();
    const row = await one("otp_codes", [["email", address]]);
    if (row && now - seconds(row.last_sent) < OTP_RESEND_SECONDS * 1000)
      throw new CommunityProblem("验证码发得太快了，请 60 秒后再试", 429, "OTP_RATE_LIMIT");
    const day = new Date(now).toISOString().slice(0, 10);
    let count = 1;
    if (row && row.sent_day === day) {
      if (row.sent_count >= OTP_DAILY_LIMIT)
        throw new CommunityProblem("今天这个邮箱的验证码次数已用完", 429, "OTP_DAILY_LIMIT");
      count = row.sent_count + 1;
    }
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
    const payload = {
      email: address, code_hash: await hash(`${address}:${code}`),
      expires: iso(now + OTP_TTL_SECONDS * 1000), attempts: 0,
      last_sent: iso(now), sent_day: day, sent_count: count,
    };
    if (row) await db.from("otp_codes").update(payload).eq("email", address);
    else await db.from("otp_codes").insert(payload);
    if (!devOtp && sendMail) {
      await sendMail(address, code);
    } else if (!devOtp) {
      throw new CommunityProblem("邮件服务尚未配置", 503, "EMAIL_NOT_CONFIGURED");
    }
    const result = { email: address, expiresIn: OTP_TTL_SECONDS };
    if (devOtp) result.devCode = code;
    return result;
  };

  const verifyCode = async (emailValue, codeValue) => {
    const address = email(emailValue);
    const code = String(codeValue ?? "").trim();
    if (!/^\d{6}$/.test(code)) throw new CommunityProblem("请输入 6 位验证码");
    const row = await one("otp_codes", [["email", address]]);
    if (!row || seconds(row.expires) * 1000 < nowMs())
      throw new CommunityProblem("验证码已过期，请重新获取", 400, "OTP_EXPIRED");
    if (row.attempts >= OTP_ATTEMPT_LIMIT)
      throw new CommunityProblem("验证码尝试次数过多，请重新获取", 429, "OTP_LOCKED");
    if (row.code_hash !== (await hash(`${address}:${code}`))) {
      await db.from("otp_codes").update({ attempts: row.attempts + 1 }).eq("email", address);
      throw new CommunityProblem("验证码不正确", 400, "OTP_INVALID");
    }
    await db.from("otp_codes").delete().eq("email", address);
    let user = await one("users", [["email", address]]);
    if (!user) {
      // Keep the base insert migration-friendly: nickname/muted_until/banned are
      // optional columns and the profile falls back when they are absent.
      const created = { id: id("u"), email: address, created_at: iso(nowMs()) };
      await db.from("users").insertIfAbsent(created, { onConflict: "email" });
      user = await one("users", [["email", address]]);
    }
    const sessionToken = token();
    await db.from("user_sessions").insert({
      token_hash: await hash(sessionToken), user_id: user.id,
      expires: iso(nowMs() + USER_SESSION_DAYS * 86400 * 1000),
    });
    return { token: sessionToken, user: userProfile(user), points: await points(user.id) };
  };

  const userFromToken = async (tokenValue) => {
    if (!tokenValue) throw new CommunityProblem("请先登录", 401, "AUTH_REQUIRED");
    const session = await one("user_sessions", [["token_hash", await hash(String(tokenValue))]]);
    if (!session || seconds(session.expires) * 1000 < nowMs())
      throw new CommunityProblem("登录已过期，请重新登录", 401, "AUTH_REQUIRED");
    const user = await one("users", [["id", session.user_id]]);
    if (!user) throw new CommunityProblem("登录已过期，请重新登录", 401, "AUTH_REQUIRED");
    return userProfile(user);
  };
  const logoutUser = async (tokenValue) => {
    if (tokenValue) await db.from("user_sessions").delete().eq("token_hash", await hash(String(tokenValue)));
  };
  const points = async (userId) => {
    const list = await all("ledger", [["user_id", userId]]);
    return list.reduce((sum, entry) => sum + Number(entry.delta || 0), 0);
  };

  // Admin -------------------------------------------------------------
  const adminLogin = async (passcode) => {
    if (!adminPasscode) throw new CommunityProblem("后台口令尚未配置", 503, "ADMIN_NOT_CONFIGURED");
    if (String(passcode ?? "") !== adminPasscode)
      throw new CommunityProblem("口令不正确", 403, "ADMIN_DENIED");
    const sessionToken = token();
    await db.from("admin_sessions").insert({
      token_hash: await hash(sessionToken), expires: iso(nowMs() + 86400 * 1000),
    });
    return { token: sessionToken };
  };
  const adminFromToken = async (tokenValue) => {
    if (!tokenValue) throw new CommunityProblem("请先登录后台", 401, "ADMIN_REQUIRED");
    const session = await one("admin_sessions", [["token_hash", await hash(String(tokenValue))]]);
    if (!session || seconds(session.expires) * 1000 < nowMs())
      throw new CommunityProblem("后台登录已过期", 401, "ADMIN_REQUIRED");
    return true;
  };
  const logoutAdmin = async (tokenValue) => {
    if (tokenValue) await db.from("admin_sessions").delete().eq("token_hash", await hash(String(tokenValue)));
  };

  // Photos (Storage) --------------------------------------------------
  const signUpload = async (user, payload) => {
    const mime = String(payload?.type ?? "").toLowerCase();
    if (!PHOTO_TYPES[mime]) throw new CommunityProblem("只支持 JPG / PNG / WebP 图片");
    const size = Number(payload?.size ?? 0);
    if (!Number.isInteger(size) || size <= 0 || size > MAX_PHOTO_BYTES)
      throw new CommunityProblem("图片需小于 1.5MB");
    if (!storage) throw new CommunityProblem("存储尚未配置", 503, "STORAGE_NOT_CONFIGURED");
    const photoId = id("p");
    const objectPath = `community/${photoId}${PHOTO_TYPES[mime]}`;
    await db.from("photos").insert({
      id: photoId, submission_id: null, user_id: user.id, path: objectPath,
      mime, size, sha256: "", created_at: iso(nowMs()),
    });
    const signed = await storage.createSignedUploadUrl(objectPath, { upsert: false });
    return { photoId, objectPath, ...signed };
  };
  const completeUpload = async (user, photoId) => {
    const photo = await one("photos", [["id", photoId], ["user_id", user.id]]);
    if (!photo) throw new CommunityProblem("图片不存在", 404, "NOT_FOUND");
    if (!storage) throw new CommunityProblem("存储尚未配置", 503, "STORAGE_NOT_CONFIGURED");
    let file;
    try {
      file = await storage.download(photo.path);
    } catch (error) {
      if (error?.code === "storage_object_not_found")
        throw new CommunityProblem("图片还没上传完成", 409, "UPLOAD_PENDING");
      throw error;
    }
    const buffer = new Uint8Array(await file.arrayBuffer());
    const type = String(file.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_PHOTO_BYTES)
      throw new CommunityProblem("图片需小于 1.5MB", 422, "INVALID_UPLOAD");
    if (type && type !== photo.mime)
      throw new CommunityProblem("图片内容与类型不匹配", 422, "INVALID_UPLOAD");
    const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", buffer))]
      .map((b) => b.toString(16).padStart(2, "0")).join("");
    await db.from("photos").update({ sha256: digest, size: buffer.byteLength }).eq("id", photo.id);
    return { photo: { id: photo.id, url: `/api/uploads/${photo.id}`, mime: photo.mime, size: buffer.byteLength } };
  };
  const photoUrl = async (photoId) => {
    const photo = await one("photos", [["id", photoId]]);
    if (!photo) throw new CommunityProblem("图片不存在", 404, "NOT_FOUND");
    if (!storage) throw new CommunityProblem("存储尚未配置", 503, "STORAGE_NOT_CONFIGURED");
    return storage.createSignedUrl(photo.path, 300);
  };
  const photosOf = async (submissionId) => {
    const list = await all("photos", [["submission_id", submissionId]]);
    return list
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
      .map((row) => ({ id: row.id, url: `/api/uploads/${row.id}`, mime: row.mime, size: row.size }));
  };

  // Submissions -------------------------------------------------------
  const campusOf = (campusId) => {
    const campus = campusById[campusId];
    if (!campus) throw new CommunityProblem("请选择有效的学校");
    return campus;
  };
  const findDuplicate = async (name, lat, lng, campusId) => {
    const target = normalizeName(name);
    const campus = campusById[campusId] ?? {};
    const slice = new Set(campus.catalogIds ?? []);
    const candidates = catalog
      .filter((item) => !slice.size || slice.has(item.id))
      .map((item) => [item.id, item.name, item.coordinates]);
    const mine = await all("submissions", [["campus_id", campusId]]);
    for (const row of mine) {
      if (!["pending", "approved"].includes(row.status)) continue;
      candidates.push([row.id, row.name, row.lat != null && row.lng != null
        ? { latitude: Number(row.lat), longitude: Number(row.lng) } : null]);
    }
    let near = null;
    for (const [candidateId, candidateName, coords] of candidates) {
      if (normalizeName(candidateName) === target) return [candidateId, "同名", "name"];
      if (!near && coords?.latitude != null && coords?.longitude != null) {
        if (haversineMeters(lat, lng, Number(coords.latitude), Number(coords.longitude)) <= 500)
          near = [candidateId, "500 米内", "near"];
      }
    }
    return near ?? [null, null, null];
  };

  const createSubmission = async (user, payload) => {
    const campus = campusOf(payload?.campusId);
    const name = String(payload?.name ?? "").trim();
    if (name.length < 2 || name.length > 40)
      throw new CommunityProblem("店名需在 2–40 个字之间");
    const kind = String(payload?.kind ?? "shop");
    if (!["shop", "stall", "canteen"].includes(kind))
      throw new CommunityProblem("商家类型无效");
    const category = String(payload?.category ?? "").trim();
    const region = String(payload?.region ?? "").trim();
    if (!(campus.categories ?? []).some((c) => c.name === category))
      throw new CommunityProblem("请选择有效的分类");
    if (!(campus.regions ?? []).includes(region))
      throw new CommunityProblem("请选择有效的区域");
    const lat = Number(payload?.lat);
    const lng = Number(payload?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)
      throw new CommunityProblem("请获取定位后再提交");
    const price = Number(payload?.price ?? 0);
    if (!Number.isInteger(price) || price < 0 || price > 100)
      throw new CommunityProblem("人均价格需在 0–100 元之间");
    const photoIds = Array.isArray(payload?.photoIds) ? payload.photoIds : [];
    if (photoIds.length < 1 || photoIds.length > 3)
      throw new CommunityProblem("请上传 1–3 张照片");
    const locationNote = String(payload?.locationNote ?? "").trim().slice(0, 120) || null;
    if (kind === "stall" && !locationNote)
      throw new CommunityProblem("摊位请填写位置说明（以现场为准）");
    const photos = [];
    for (const photoId of photoIds) {
      const photo = await one("photos", [["id", photoId], ["user_id", user.id]]);
      if (!photo) throw new CommunityProblem("照片无效或已被使用");
      photos.push(photo);
    }
    const [duplicateOf, duplicateReason, duplicateKind] = await findDuplicate(name, lat, lng, campus.id);
    if (duplicateKind === "name")
      throw new CommunityProblem("这家店已经在目录里或已有人提交，请等待审核", 409, "DUPLICATE_SUBMISSION");
    const submissionId = id("s");
    const now = iso(nowMs());
    for (const photo of photos) {
      const claimed = rows(await db.from("photos")
        .update({ submission_id: submissionId })
        .eq("id", photo.id).eq("user_id", user.id).is("submission_id", null)
        .select("id"));
      if (!claimed.length) throw new CommunityProblem("照片无效或已被使用", 409, "PHOTO_CONFLICT");
    }
    await db.from("submissions").insert({
      id: submissionId, user_id: user.id, campus_id: campus.id, name, kind,
      category, region, address: String(payload?.address ?? "").trim().slice(0, 120) || null,
      lat: String(lat), lng: String(lng), coord_system: "WGS84", location_note: locationNote,
      hours_note: String(payload?.hoursNote ?? "").slice(0, 120) || null, price,
      description: String(payload?.description ?? "").trim().slice(0, 200) || null,
      status: "pending", duplicate_of: duplicateOf, duplicate_reason: duplicateReason,
      review_note: null, reviewed_at: null, created_at: now, updated_at: now,
    });
    return submission(submissionId);
  };

  const submission = async (submissionId) => {
    const row = await one("submissions", [["id", submissionId]]);
    if (!row) throw new CommunityProblem("提交记录不存在", 404, "NOT_FOUND");
    return { ...row, photos: await photosOf(submissionId) };
  };
  const mySubmissions = async (user) => {
    const list = await all("submissions", [["user_id", user.id]]);
    list.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    return Promise.all(list.map(async (row) => ({ ...row, photos: await photosOf(row.id) })));
  };
  const adminSubmissions = async (status = null) => {
    const list = status ? await all("submissions", [["status", status]]) : await all("submissions");
    list.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    return Promise.all(list.map(async (row) => {
      const user = await one("users", [["id", row.user_id]]);
      return { ...row, email: user?.email ?? "", photos: await photosOf(row.id) };
    }));
  };

  const vendorFrom = (row, photos) => {
    const photo = photos[0]?.url ?? "/food-fallback.svg";
    const day = new Date().toISOString().slice(0, 10);
    return {
      id: `community-${row.id}`, campusId: row.campus_id, name: row.name, kind: row.kind,
      category: row.category, region: row.region, price: row.price, priceMax: null,
      currency: "CNY", image: photo,
      description: row.description || "同学提交、后台审核通过的店铺。",
      tags: ["同学共建"], demo: false,
      locationLabel: row.address || "位置见说明", address: row.address,
      floor: null, window: null, distanceMeters: null,
      coordinates: { latitude: Number(row.lat), longitude: Number(row.lng), system: "WGS84", source: "field_gps", accuracyMeters: null },
      hours: [], hoursNote: row.hours_note,
      locationPrecision: row.kind === "stall" ? "gate" : "storefront",
      locationNote: row.location_note, servesRecipeIds: [],
      verification: { status: "verified", source: `${day} 用户提交，后台审核通过`, verifiedAt: day, method: "vendor_contact" },
      imageSource: { provider: "同学实拍", url: "", kind: "on-site-photo", note: "提交者确认有权使用", license: "提交者授权，仅限本项目使用", takenAt: day },
    };
  };

  const reviewSubmission = async (submissionId, action, note = null) => {
    const row = await one("submissions", [["id", submissionId]]);
    if (!row) throw new CommunityProblem("提交记录不存在", 404, "NOT_FOUND");
    if (action === "approve" && row.status === "approved")
      return { status: "approved", points: POINTS_PER_STORE };
    if (action === "reject" && row.status === "rejected")
      return { status: "rejected", points: 0 };
    if (action === "revoke" && row.status === "revoked")
      return { status: "revoked", points: -POINTS_PER_STORE };
    const nextStatus = { approve: "approved", reject: "rejected", revoke: "revoked" }[action];
    if (!nextStatus) throw new CommunityProblem("操作无效");
    const updated = rows(await db.from("submissions")
      .update({ status: nextStatus, review_note: note, reviewed_at: iso(nowMs()), updated_at: iso(nowMs()) })
      .eq("id", submissionId).eq("status", row.status).select("id"));
    if (!updated.length) throw new CommunityProblem("当前状态不能执行这个操作", 409, "WRONG_STATUS");
    if (action === "approve") {
      const vendor = vendorFrom(row, await photosOf(submissionId));
      await db.from("community_vendors").insertIfAbsent({
        id: vendor.id, submission_id: submissionId, campus_id: vendor.campusId,
        name: vendor.name, kind: vendor.kind, category: vendor.category, region: vendor.region,
        price: vendor.price, description: vendor.description, image: vendor.image,
        address: vendor.address, lat: row.lat, lng: row.lng, coord_system: "WGS84",
        location_note: row.location_note, hours_note: row.hours_note, active: true,
        created_at: iso(nowMs()),
      }, { onConflict: "submission_id" });
      await db.from("ledger").insertIfAbsent({
        id: id("l"), user_id: row.user_id, delta: POINTS_PER_STORE,
        reason: "submission_approved", ref: submissionId, created_at: iso(nowMs()),
      }, { onConflict: "user_id,reason,ref" });
      await audit("admin", "approve_submission", submissionId, note);
      return { status: "approved", vendor, points: POINTS_PER_STORE };
    }
    if (action === "reject") {
      await audit("admin", "reject_submission", submissionId, note);
      return { status: "rejected", points: 0 };
    }
    await db.from("community_vendors").update({ active: false }).eq("submission_id", submissionId);
    await db.from("ledger").insertIfAbsent({
      id: id("l"), user_id: row.user_id, delta: -POINTS_PER_STORE,
      reason: "submission_revoked", ref: submissionId, created_at: iso(nowMs()),
    }, { onConflict: "user_id,reason,ref" });
    await audit("admin", "revoke_submission", submissionId, note);
    return { status: "revoked", points: -POINTS_PER_STORE };
  };

  const mergeSubmission = async (submissionId, targetId) => {
    const row = await one("submissions", [["id", submissionId]]);
    if (!row || !["pending", "approved"].includes(row.status))
      throw new CommunityProblem("当前提交不能合并", 409, "WRONG_STATUS");
    let cursor = await one("submissions", [["id", targetId]]);
    if (!cursor) {
      if (!catalog.some((item) => item.id === targetId))
        throw new CommunityProblem("合并目标不存在", 404, "NOT_FOUND");
    } else {
      for (let i = 0; i < 20 && cursor; i++) {
        if (!cursor.duplicate_of) break;
        if (cursor.duplicate_of === submissionId)
          throw new CommunityProblem("合并关系不能成环", 409, "MERGE_CYCLE");
        cursor = await one("submissions", [["id", cursor.duplicate_of]]);
      }
    }
    const removedVendorId = row.status === "approved" ? `community-${submissionId}` : null;
    if (removedVendorId) {
      await db.from("community_vendors").update({ active: false }).eq("submission_id", submissionId);
      await db.from("ledger").insertIfAbsent({
        id: id("l"), user_id: row.user_id, delta: -POINTS_PER_STORE,
        reason: "submission_merged", ref: submissionId, created_at: iso(nowMs()),
      }, { onConflict: "user_id,reason,ref" });
    }
    await db.from("submissions").update({
      status: "merged", duplicate_of: targetId,
      reviewed_at: iso(nowMs()), updated_at: iso(nowMs()),
    }).eq("id", submissionId).select("id");
    await audit("admin", "merge_submission", submissionId, targetId);
    return { status: "merged", target: targetId, removedVendorId, points: removedVendorId ? -POINTS_PER_STORE : 0 };
  };

  const communityVendors = async () => {
    const list = await all("community_vendors", [["active", true]]);
    list.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    return list.map((row) => ({
      id: row.id, campusId: row.campus_id, name: row.name, kind: row.kind,
      category: row.category, region: row.region, price: row.price, priceMax: null,
      currency: "CNY", image: row.image || "/food-fallback.svg",
      description: row.description || "同学提交、后台审核通过的店铺。",
      tags: ["同学共建"], demo: false, locationLabel: row.address || "位置见说明",
      address: row.address, floor: null, window: null, distanceMeters: null,
      coordinates: { latitude: Number(row.lat), longitude: Number(row.lng), system: "WGS84", source: "field_gps", accuracyMeters: null },
      hours: [], hoursNote: row.hours_note,
      locationPrecision: row.kind === "stall" ? "gate" : "storefront",
      locationNote: row.location_note, servesRecipeIds: [],
      verification: { status: "verified", source: "用户提交，后台审核通过", verifiedAt: String(row.created_at).slice(0, 10), method: "vendor_contact" },
      imageSource: { provider: "同学实拍", url: "", kind: "on-site-photo", note: "提交者确认有权使用", license: "提交者授权，仅限本项目使用", takenAt: String(row.created_at).slice(0, 10) },
    }));
  };

  // Campaigns ---------------------------------------------------------
  const campaignRow = (row) => ({
    id: row.id, title: row.title, subtitle: row.subtitle, image: row.image,
    ctaLabel: row.cta_label, linkType: row.link_type, linkUrl: row.link_url,
    campusId: row.campus_id, startsAt: row.starts_at, endsAt: row.ends_at,
    priority: row.priority, enabled: Boolean(row.enabled),
  });
  const saveCampaignRow = async (campaign) => {
    const payload = {
      id: campaign.id, title: campaign.title, subtitle: campaign.subtitle ?? null,
      image: campaign.image ?? null, cta_label: campaign.ctaLabel, link_type: campaign.linkType,
      link_url: campaign.linkUrl, campus_id: campaign.campusId ?? null,
      starts_at: campaign.startsAt, ends_at: campaign.endsAt,
      priority: Number(campaign.priority ?? 0), enabled: Boolean(campaign.enabled),
      created_at: campaign.createdAt ?? iso(nowMs()), updated_at: iso(nowMs()),
    };
    const existing = await one("campaigns", [["id", campaign.id]]);
    if (existing) await db.from("campaigns").update(payload).eq("id", campaign.id);
    else await db.from("campaigns").insert(payload);
  };
  const campaigns = async () => {
    const list = await all("campaigns");
    list.sort((a, b) => (Number(b.priority) - Number(a.priority)) || String(a.starts_at).localeCompare(String(b.starts_at)));
    return list.map(campaignRow);
  };
  const saveCampaign = async (payload) => {
    const campaign = { ...(payload ?? {}) };
    if (!String(campaign.id ?? "").trim()) campaign.id = id("c");
    for (const key of ["title", "ctaLabel", "linkType", "linkUrl", "startsAt", "endsAt"])
      if (!String(campaign[key] ?? "").trim())
        throw new CommunityProblem(`活动缺少 ${key}`);
    if (!["internal", "external"].includes(campaign.linkType))
      throw new CommunityProblem("linkType 无效");
    if (campaign.linkType === "internal" && !["ingredients", "create-room", "join-room", "catalog", "community"].includes(campaign.linkUrl))
      throw new CommunityProblem("内链动作无效");
    if (campaign.linkType === "external" && !/^https?:\/\//.test(campaign.linkUrl))
      throw new CommunityProblem("外链必须是 http(s)");
    const start = Date.parse(campaign.startsAt);
    const end = Date.parse(campaign.endsAt);
    if (Number.isNaN(start) || Number.isNaN(end) || start >= end)
      throw new CommunityProblem("活动时间必须是 ISO 格式且开始早于结束");
    if (campaign.campusId && !campusById[campaign.campusId])
      throw new CommunityProblem("活动校区不存在");
    if (!Number.isInteger(campaign.priority ?? 0) || (campaign.priority ?? 0) < 0 || (campaign.priority ?? 0) > 100)
      throw new CommunityProblem("活动优先级需在 0–100 之间");
    await saveCampaignRow(campaign);
    await audit("admin", "save_campaign", campaign.id);
    return campaign;
  };
  const deleteCampaign = async (campaignId) => {
    await db.from("campaigns").delete().eq("id", campaignId);
    await audit("admin", "delete_campaign", campaignId);
    return true;
  };
  const auditLog = async (limit = 100) => {
    const list = await all("audit_log");
    list.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    return list.slice(0, limit);
  };

  // Seed campaigns once, mirroring the local service.
  if (!(await all("campaigns")).length) {
    for (const item of campaignsSeed) {
      try {
        await saveCampaignRow({
          id: item.id, title: item.title, subtitle: item.subtitle ?? null,
          image: item.image ?? null, ctaLabel: item.ctaLabel, linkType: item.linkType,
          linkUrl: item.linkUrl, campusId: item.campusId ?? null,
          startsAt: item.startsAt, endsAt: item.endsAt,
          priority: item.priority ?? 0, enabled: item.enabled !== false,
        });
      } catch {
        // A malformed seed must not block the function; the admin can re-save it.
      }
    }
  }

  return {
    requestCode, verifyCode, userFromToken, logoutUser, points,
    adminLogin, adminFromToken, logoutAdmin, audit,
    signUpload, completeUpload, photoUrl,
    createSubmission, mySubmissions, adminSubmissions,
    reviewSubmission, mergeSubmission, communityVendors,
    campaigns, saveCampaign, deleteCampaign, auditLog,
  };
}

export { CommunityProblem };

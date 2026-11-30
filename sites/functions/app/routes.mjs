// Authoritative two-person matching on Qoder Sites (Deno Edge Function + managed SQL).
// Mirrors server/core.py contracts and error codes. Concurrency is reproduced with
// unique constraints + single-row conditional writes (CAS): the managed database
// exposes no multi-statement transactions, so every guarded write carries its own
// predicate and every "exactly once" decision is a conditional update.
import { CommunityProblem } from "./community.mjs";
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const sha256 = async (text) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
};
const nowSec = () => Date.now() / 1000;
const randomCode = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(6)), (n) => CODE_ALPHABET[n % CODE_ALPHABET.length]).join("");
const randomPick = (list) => list[crypto.getRandomValues(new Uint32Array(1))[0] % list.length];

export class Problem extends Error {
  constructor(message, status = 400, code = "INVALID_REQUEST") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function createRoomService({ db, catalog, campuses = [], campaigns = [], ttl = 86400 }) {
  const regions = new Set(catalog.map((r) => r.region));
  const types = new Set(catalog.map((r) => r.category));
  const campusById = Object.fromEntries(
    (campuses || []).filter((c) => c && c.id).map((c) => [c.id, c]),
  );
  const rows = (result) => {
    if (result?.error)
      throw new Problem(result.error.message ?? "服务暂时忙，请稍后重试", result.error.status ?? 500, result.error.code ?? "SERVER_ERROR");
    return result?.data ?? [];
  };
  const query = (table, predicates) => {
    let q = db.from(table).select("*");
    for (const [k, v] of predicates) q = v === null ? q.is(k, null) : q.eq(k, v);
    return q;
  };
  const one = async (table, predicates) => (rows(await query(table, predicates).limit(1)))[0] ?? null;
  const all = async (table, predicates) => rows(await query(table, predicates));

  const identity = async (token) => {
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{40,128}$/.test(token))
      throw new Problem("设备凭证无效，请刷新后重试", 401, "INVALID_TOKEN");
    return sha256(token);
  };
  const cleanName = (value) => {
    if (typeof value !== "string") throw new Problem("请输入 1～12 个字的昵称");
    const v = value.trim().split("").filter((c) => c.charCodeAt(0) >= 32 || c === " ").join("");
    if (v.length < 1 || v.length > 12) throw new Problem("请输入 1～12 个字的昵称");
    return v;
  };
  const cleanTheme = (value) => {
    if (value == null) return null;
    if (typeof value !== "object" || Array.isArray(value))
      throw new Problem("饭局主题格式不正确");
    const recipeId = value.recipeId;
    const name = value.name;
    if (typeof recipeId !== "string" || !/^[a-z0-9-]{1,80}$/.test(recipeId))
      throw new Problem("饭局主题菜谱无效");
    if (typeof name !== "string") throw new Problem("饭局主题名称无效");
    const clean = name.trim().split("").filter((c) => c.charCodeAt(0) >= 32 || c === " ").join("");
    if (clean.length < 1 || clean.length > 24)
      throw new Problem("饭局主题名称需在 1～24 个字之间");
    return { recipeId, name: clean };
  };
  const cleanFilters = (value) => {
    const v = value ?? {};
    if (typeof v !== "object" || Array.isArray(v)) throw new Problem("筛选条件格式不正确");
    const maxPrice = v.maxPrice ?? 40;
    const deckSize = v.deckSize ?? 12;
    const region = v.region ?? "all";
    const categories = v.categories ?? [];
    const campusId = v.campusId ?? null;
    if (!Number.isInteger(maxPrice) || maxPrice < 5 || maxPrice > 100)
      throw new Problem("人均预算需在 5～100 元之间");
    if (!Number.isInteger(deckSize) || ![6, 12, 24].includes(deckSize))
      throw new Problem("每轮可选 6、12 或 24 张卡片");
    if (typeof region !== "string" || !(region === "all" || regions.has(region)))
      throw new Problem("请选择有效的校园区域");
    if (
      !Array.isArray(categories) ||
      categories.length > types.size ||
      categories.some((c) => typeof c !== "string" || !types.has(c))
    )
      throw new Problem("请选择有效的餐饮类型");
    if (campusId !== null && (typeof campusId !== "string" || !campusById[campusId]))
      throw new Problem("请选择有效的学校");
    return { maxPrice, deckSize, region, categories: [...new Set(categories)].sort(), campusId };
  };

  const getRoom = async (code) => {
    if (typeof code !== "string" || !/^[A-Z2-9]{6}$/.test(code))
      throw new Problem("请输入 6 位饭局码", 400, "INVALID_CODE");
    const room = await one("rooms", [["code", code]]);
    if (!room) throw new Problem("没找到这个饭局，请检查房间码", 404, "NOT_FOUND");
    if (Date.parse(room.expires_at) <= Date.now()) throw new Problem("饭局已超过 24 小时，请重新发起", 410, "EXPIRED");
    return room;
  };
  const getSeat = async (code, hash) => {
    const seat = await one("seats", [["room", code], ["occupant_hash", hash]]);
    if (!seat) throw new Problem("你尚未加入这个饭局", 403, "NOT_A_MEMBER");
    return seat;
  };
  const checkRound = (room, supplied) => {
    if (!Number.isInteger(supplied) || supplied !== room.round)
      throw new Problem("饭局已经进入新一轮，已为你刷新", 409, "STALE_ROUND");
  };
  const bump = async (code) => {
    for (let i = 0; i < 6; i++) {
      const room = await one("rooms", [["code", code]]);
      const updated = rows(
        await db.from("rooms").update({ revision: room.revision + 1 }).eq("code", code).eq("revision", room.revision).select("code"),
      );
      if (updated.length) return;
    }
    // A silent failure leaves polling clients stuck on the old revision. The
    // managed DB has no multi-statement transactions, so the last resort is an
    // unconditional bump: it may lose one concurrent increment, but clients
    // always observe a newer revision than the one they polled.
    const latest = await one("rooms", [["code", code]]);
    if (latest) {
      await db.from("rooms")
        .update({ revision: latest.revision + 1 })
        .eq("code", code);
    }
  };
  const seatCount = async (code, round, seat) =>
    (await all("choices", [["room", code], ["round", round], ["seat", seat]])).length;

  const snapshot = async (code, hash) => {
    const room = await getRoom(code);
    const me = await getSeat(code, hash);
    const seats = await all("seats", [["room", code]]);
    const peer = seats.find((s) => s.seat !== me.seat) ?? null;
    const choices = await all("choices", [["room", code], ["round", room.round]]);
    const mine = choices.filter((c) => c.seat === me.seat);
    const theirs = choices.filter((c) => peer && c.seat === peer.seat);
    const frozen = Object.fromEntries(room.catalog.map((r) => [r.id, r]));
    return {
      code,
      phase: room.phase,
      round: room.round,
      revision: room.revision,
      expiresAt: Date.parse(room.expires_at) / 1000,
      theme: room.theme ?? null,
      filters: room.filters,
      memberCount: seats.filter((s) => s.occupant_hash).length,
      restaurants: room.deck.map((id) => frozen[id]),
      me: {
        seat: me.seat,
        name: me.name,
        choices: Object.fromEntries(mine.map((c) => [c.restaurant, c.vote])),
        submitted: mine.length,
        replayReady: me.replay_ready,
      },
      partner: !peer || !peer.occupant_hash
        ? null
        : { name: peer.name, submitted: theirs.length, replayReady: peer.replay_ready },
      result: room.result ?? null,
    };
  };

  const ensureSeats = async (code, hostHash, hostName) => {
    await db.from("seats").insertIfAbsent(
      { room: code, seat: 0, occupant_hash: hostHash, name: hostName, replay_ready: false },
      { onConflict: "room,seat" },
    );
    await db.from("seats").insertIfAbsent(
      { room: code, seat: 1, occupant_hash: null, name: "", replay_ready: false },
      { onConflict: "room,seat" },
    );
  };

  return {
    catalog,
    async read(code, token) {
      return snapshot(code, await identity(token));
    },
    async create(token, name, filters, requestId, theme) {
      const hash = await identity(token);
      const clean = cleanName(name);
      const f = cleanFilters(filters);
      const t = cleanTheme(theme);
      if (typeof requestId !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(requestId))
        throw new Problem("创建请求标识无效");
      const key = await sha256(hash + requestId);
      const created = new Date();
      let code = randomCode();
      const inserted = rows(
        await db.from("rooms").insertIfAbsent(
          {
            code, phase: "waiting", round: 1, revision: 1,
            created_at: created.toISOString(), expires_at: new Date(created.getTime() + ttl * 1000).toISOString(),
            filters: f, deck: [], result: null, catalog, creation_key: key, theme: t,
          },
          { onConflict: "creation_key" },
        ).select("code"),
      );
      if (inserted.length) code = inserted[0].code;
      else {
        const existing = await one("rooms", [["creation_key", key]]);
        if (!existing) throw new Problem("服务暂时忙，请稍后重试", 500, "SERVER_ERROR");
        code = existing.code;
      }
      await ensureSeats(code, hash, clean);
      return snapshot(code, hash);
    },
    async join(code, token, name) {
      const hash = await identity(token);
      const clean = cleanName(name);
      const room = await getRoom(code);
      if (room.phase === "closed") throw new Problem("饭局已经结束，重新发起一个吧", 410, "CLOSED");
      const mine = await one("seats", [["room", code], ["occupant_hash", hash]]);
      if (mine) return snapshot(code, hash);
      // Fullness is checked before phase so a third visitor reads "seated two",
      // matching the reference backend's error ordering.
      const seated = (await all("seats", [["room", code]])).filter((s) => s.occupant_hash).length;
      if (seated >= 2) throw new Problem("这个饭局已经坐满两个人啦", 409, "ROOM_FULL");
      if (room.phase !== "waiting") throw new Problem("饭局已开始，请发起一个新饭局", 409, "ALREADY_STARTED");
      for (let attempt = 0; attempt < 3; attempt++) {
        const seats = await all("seats", [["room", code]]);
        const free = seats.find((s) => !s.occupant_hash);
        if (!free) throw new Problem("这个饭局已经坐满两个人啦", 409, "ROOM_FULL");
        const claimed = rows(
          await db.from("seats")
            .update({ occupant_hash: hash, name: clean })
            .eq("room", code).eq("seat", free.seat).is("occupant_hash", null)
            .select("seat"),
        );
        if (claimed.length) {
          await bump(code);
          return snapshot(code, hash);
        }
        const again = await one("seats", [["room", code], ["occupant_hash", hash]]);
        if (again) return snapshot(code, hash);
      }
      throw new Problem("这个饭局已经坐满两个人啦", 409, "ROOM_FULL");
    },
    async start(code, token, round, filters) {
      const hash = await identity(token);
      const room = await getRoom(code);
      const me = await getSeat(code, hash);
      checkRound(room, round);
      if (me.seat !== 0) throw new Problem("请等待发起人开始选餐", 403, "HOST_ONLY");
      if (room.phase === "choosing") return snapshot(code, hash);
      if (room.phase !== "waiting") throw new Problem("当前饭局不能开始选餐", 409, "WRONG_PHASE");
      const seats = await all("seats", [["room", code]]);
      if (seats.filter((s) => s.occupant_hash).length !== 2)
        throw new Problem("等饭搭子加入，就可以开始啦", 409, "NEED_PARTNER");
      const f = cleanFilters(filters);
      const frozenCampus = room.filters?.campusId ?? null;
      if (frozenCampus && f.campusId !== frozenCampus)
        throw new Problem("这个饭局创建时已选定学校，不能中途更换", 409, "CAMPUS_LOCKED");
      const campusIds = f.campusId
        ? new Set(campusById[f.campusId]?.catalogIds ?? [])
        : null;
      const candidates = room.catalog
        .filter((r) => r.price <= f.maxPrice && (f.region === "all" || r.region === f.region) && (!f.categories.length || f.categories.includes(r.category)) && (campusIds === null || campusIds.has(r.id)))
        .map((r) => r.id);
      if (!candidates.length) throw new Problem("暂时没有符合条件的餐饮，试试放宽预算或类型", 409, "NO_CANDIDATES");
      for (let i = candidates.length - 1; i > 0; i--) {
        const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
        [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
      }
      const deck = candidates.slice(0, f.deckSize);
      const updated = rows(
        await db.from("rooms")
          .update({ phase: "choosing", filters: f, deck, revision: room.revision + 1 })
          .eq("code", code).eq("phase", "waiting").eq("round", round)
          .select("code"),
      );
      if (!updated.length) return snapshot(code, hash);
      return snapshot(code, hash);
    },
    async choose(code, token, round, restaurantId, vote) {
      if (typeof vote !== "boolean" || typeof restaurantId !== "string")
        throw new Problem("选餐提交格式不正确");
      const hash = await identity(token);
      const room = await getRoom(code);
      const me = await getSeat(code, hash);
      checkRound(room, round);
      const previous = await one("choices", [["room", code], ["round", round], ["seat", me.seat], ["restaurant", restaurantId]]);
      if (previous) {
        if (previous.vote !== vote) throw new Problem("这张卡片已提交，不能重复更改", 409, "CHOICE_LOCKED");
        return snapshot(code, hash);
      }
      if (room.phase !== "choosing") throw new Problem("当前不在选餐阶段", 409, "WRONG_PHASE");
      const count = await seatCount(code, round, me.seat);
      if (count >= room.deck.length || room.deck[count] !== restaurantId)
        throw new Problem("卡片顺序已更新，请重试当前卡片", 409, "OUT_OF_ORDER");
      await db.from("choices").insertIfAbsent(
        { room: code, round, seat: me.seat, restaurant: restaurantId, vote },
        { onConflict: "room,round,seat,restaurant" },
      );
      const total = (await all("choices", [["room", code], ["round", round]])).length;
      if (total === room.deck.length * 2) {
        const accepted = await all("choices", [["room", code], ["round", round], ["vote", true]]);
        const byRestaurant = new Map();
        for (const c of accepted) {
          const set = byRestaurant.get(c.restaurant) ?? new Set();
          set.add(c.seat);
          byRestaurant.set(c.restaurant, set);
        }
        const matches = [...byRestaurant.entries()].filter(([, seats]) => seats.size === 2).map(([id]) => id);
        const result = { matches, chosen: matches.length ? randomPick(matches) : null };
        await db.from("rooms").update({ phase: "complete", result }).eq("code", code).is("result", null).select("code");
      }
      await bump(code);
      return snapshot(code, hash);
    },
    async replay(code, token, round) {
      const hash = await identity(token);
      const room = await getRoom(code);
      const me = await getSeat(code, hash);
      checkRound(room, round);
      if (room.phase !== "complete") throw new Problem("这一轮还没有结束", 409, "WRONG_PHASE");
      await db.from("seats").update({ replay_ready: true }).eq("room", code).eq("seat", me.seat);
      const seats = await all("seats", [["room", code]]);
      if (seats.every((s) => s.replay_ready)) {
        const advanced = rows(
          await db.from("rooms")
            .update({ phase: "waiting", round: round + 1, deck: [], result: null, revision: room.revision + 1 })
            .eq("code", code).eq("round", round).eq("phase", "complete")
            .select("code"),
        );
        if (advanced.length)
          await db.from("seats").update({ replay_ready: false }).eq("room", code);
      }
      await bump(code);
      return snapshot(code, hash);
    },
    async leave(code, token, round) {
      const hash = await identity(token);
      const room = await getRoom(code);
      await getSeat(code, hash);
      checkRound(room, round);
      await db.from("rooms").update({ phase: "closed", revision: room.revision + 1 }).eq("code", code).select("code");
      return snapshot(code, hash);
    },
    async cleanup() {
      const expired = rows(await db.from("rooms").select("code").lt("expires_at", new Date().toISOString()));
      for (const { code } of expired) {
        await db.from("choices").delete().eq("room", code);
        await db.from("seats").delete().eq("room", code);
        await db.from("rooms").delete().eq("code", code);
      }
    },
  };
}

export function application({ db, catalog, campuses = [], campaigns = [], community = null, ai = null, feed = null, ttl }) {
  const service = createRoomService({ db, catalog, campuses, campaigns, ttl });
  const campaignsView = (source, campusId) => {
    const now = Date.now();
    return (source || [])
      .filter((item) => {
        if (!item || item.enabled === false) return false;
        if (item.campusId != null && item.campusId !== campusId) return false;
        if (item.startsAt && now < Date.parse(item.startsAt)) return false;
        if (item.endsAt && now > Date.parse(item.endsAt)) return false;
        return true;
      })
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  };
  const limits = new Map();
  const limited = (ip) => {
    const t = Date.now();
    const list = (limits.get(ip) ?? []).filter((x) => t - x < 600000);
    if (list.length >= 100) throw new Problem("操作有点频繁，稍后再试试", 429, "RATE_LIMITED");
    list.push(t);
    limits.set(ip, list);
    if (limits.size > 1000) for (const [k, v] of limits) if (!v.length || t - v[v.length - 1] > 600000) limits.delete(k);
  };
  const readBody = async (request, maxBytes = 8192) => {
    const length = Number(request.headers.get("content-length") ?? "0");
    if (!Number.isFinite(length) || length < 0 || length > maxBytes) throw new Problem("请求内容太大", 413);
    const text = await request.text();
    if (new TextEncoder().encode(text).length > maxBytes) throw new Problem("请求内容太大", 413);
    let body;
    try { body = JSON.parse(text || "{}"); } catch { throw new Problem("请求内容不是有效 JSON"); }
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw new Problem("请求内容必须为对象");
    return body;
  };
  const tokenOf = (request) => {
    // The Sites gateway rewrites platform Authorization, so the anonymous device
    // credential travels in a dedicated header; the Python backend still uses
    // Authorization. Accept either.
    const direct = request.headers.get("x-device-token");
    if (direct) return direct;
    const auth = request.headers.get("authorization") ?? "";
    return auth.startsWith("Bearer ") ? auth.slice(7) : "";
  };
  const json = (payload, status = 200, headers = {}) =>
    new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
  const communityToken = (request) => {
    const direct = request.headers.get("x-community-token");
    if (direct) return direct;
    const auth = request.headers.get("authorization") ?? "";
    return auth.startsWith("Bearer ") ? auth.slice(7) : "";
  };
  const adminToken = (request) => request.headers.get("x-admin-token") ?? "";
  const needCommunity = () => {
    if (!community) throw new Problem("社区服务未启用", 503, "COMMUNITY_DISABLED");
    return community;
  };
  const needFeed = () => {
    // Feed ships enabled; FEED_ENABLED=0 disables it as a kill switch, in which
    // case feed routes answer 503 while the legacy /community.html page remains.
    if (!feed) throw new Problem("社区 feed 暂未开启", 503, "FEED_DISABLED");
    return feed;
  };
  const optionalCommunityUser = async (request) => {
    const token = communityToken(request);
    if (!token) return null;
    try {
      return await community.userFromToken(token);
    } catch (error) {
      // Mirrors server/main.py optional_user(): an expired token falls back to an
      // anonymous read instead of failing the public feed.
      if (error instanceof CommunityProblem) return null;
      throw error;
    }
  };

  return async (request, ip) => {
    let requestId;
    try {
      const client = ip || (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim();
      const pathname = new URL(request.url).pathname;
      const match = pathname.match(/^\/(?:functions\/v1\/)?(?:app|app-d[0-9a-f]{32})(\/.*)?$/);
      if (!match) throw new Problem("接口不存在", 404, "NOT_FOUND");
      const path = match[1] || "/";
      const method = request.method;
      if (path === "/api/health" && method === "GET")
        return json({
          status: "ok",
          service: "tonight-eats",
          demo: catalog.some((restaurant) => restaurant.demo),
          restaurantCount: catalog.length,
        });
      if (path === "/api/restaurants" && method === "GET") {
        const extra = community ? await community.communityVendors() : [];
        return json({ restaurants: [...catalog, ...extra] });
      }
      if (path === "/api/campuses" && method === "GET") return json({ campuses });
      if (path === "/api/campaigns" && method === "GET") {
        const campusId = new URL(request.url).searchParams.get("campus") || null;
        const source = community ? await community.campaigns() : campaigns;
        return json({ campaigns: campaignsView(source, campusId) });
      }
      if (path === "/campaigns.json" && method === "GET")
        return json(community ? await community.campaigns() : campaigns);

      if (path === "/api/ai/preferences/parse" && method === "POST") {
        const token = tokenOf(request);
        if (!ai) throw new Problem("AI 暂时不可用，请继续手动选择", 503, "AI_NOT_CONFIGURED");
        await ai.assertToken(token);
        let body;
        try {
          body = await readBody(request, 4096);
        } catch (error) {
          if (error instanceof Problem && error.code === "INVALID_REQUEST" && (error.status === 400 || error.status === 413))
            throw new Problem("请求内容或请求标识不正确", 400, "INVALID_REQUEST");
          throw error;
        }
        if (typeof body.requestId === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(body.requestId)) requestId = body.requestId;
        return json({ ok: true, requestId, ...(await ai.parse(token, body.requestId, body.text, client)) });
      }

      // ---- community: auth, submissions, admin, campaigns ----
      if (path === "/api/auth/request-code" && method === "POST") {
        needCommunity();
        if (client) limited(client);
        return json(await community.requestCode((await readBody(request)).email));
      }
      if (path === "/api/auth/verify" && method === "POST") {
        needCommunity();
        const body = await readBody(request);
        return json(await community.verifyCode(body.email, body.code));
      }
      if (path === "/api/auth/me" && method === "GET") {
        needCommunity();
        const user = await community.userFromToken(communityToken(request));
        return json({ user, points: await community.points(user.id) });
      }
      if (path === "/api/auth/logout" && method === "POST") {
        needCommunity();
        await community.logoutUser(communityToken(request));
        return json({ ok: true });
      }
      if (path === "/api/my/submissions" && method === "GET") {
        needCommunity();
        const user = await community.userFromToken(communityToken(request));
        return json({ submissions: await community.mySubmissions(user) });
      }
      if (path === "/api/uploads" && method === "POST") {
        needCommunity();
        const user = await community.userFromToken(communityToken(request));
        return json(await community.signUpload(user, await readBody(request)), 201);
      }
      const uploadComplete = path.match(/^\/api\/uploads\/([A-Za-z0-9_-]+)\/complete$/);
      if (uploadComplete && method === "POST") {
        needCommunity();
        const user = await community.userFromToken(communityToken(request));
        return json(await community.completeUpload(user, uploadComplete[1]));
      }
      const uploadView = path.match(/^\/api\/uploads\/([A-Za-z0-9_-]+)$/);
      if (uploadView && method === "GET") {
        needCommunity();
        const signed = await community.photoUrl(uploadView[1]);
        const location = signed?.url ?? signed?.signedUrl ?? String(signed);
        return new Response(null, { status: 302, headers: { location } });
      }
      if (path === "/api/submissions" && method === "POST") {
        needCommunity();
        const user = await community.userFromToken(communityToken(request));
        return json({ submission: await community.createSubmission(user, await readBody(request)) }, 201);
      }
      if (path === "/api/admin/login" && method === "POST") {
        needCommunity();
        if (client) limited(client);
        return json(await community.adminLogin((await readBody(request)).passcode));
      }
      if (path === "/api/admin/me" && method === "GET") {
        needCommunity();
        await community.adminFromToken(adminToken(request));
        return json({ ok: true });
      }
      if (path === "/api/admin/logout" && method === "POST") {
        needCommunity();
        await community.logoutAdmin(adminToken(request));
        return json({ ok: true });
      }
      if (path === "/api/admin/submissions" && method === "GET") {
        needCommunity();
        await community.adminFromToken(adminToken(request));
        const status = new URL(request.url).searchParams.get("status");
        return json({ submissions: await community.adminSubmissions(status) });
      }
      const review = path.match(/^\/api\/admin\/submissions\/([A-Za-z0-9_-]+)\/review$/);
      if (review && method === "POST") {
        needCommunity();
        await community.adminFromToken(adminToken(request));
        const body = await readBody(request);
        return json(await community.reviewSubmission(review[1], body.action, body.note));
      }
      const merge = path.match(/^\/api\/admin\/submissions\/([A-Za-z0-9_-]+)\/merge$/);
      if (merge && method === "POST") {
        needCommunity();
        await community.adminFromToken(adminToken(request));
        return json(await community.mergeSubmission(merge[1], (await readBody(request)).targetId));
      }
      if (path === "/api/admin/campaigns" && method === "GET") {
        needCommunity();
        await community.adminFromToken(adminToken(request));
        return json({ campaigns: await community.campaigns() });
      }
      if (path === "/api/admin/campaigns" && method === "POST") {
        needCommunity();
        await community.adminFromToken(adminToken(request));
        return json({ campaign: await community.saveCampaign(await readBody(request)) });
      }
      if (path === "/api/admin/campaigns/delete" && method === "POST") {
        needCommunity();
        await community.adminFromToken(adminToken(request));
        await community.deleteCampaign((await readBody(request)).id);
        return json({ ok: true });
      }
      if (path === "/api/admin/audit" && method === "GET") {
        needCommunity();
        await community.adminFromToken(adminToken(request));
        return json({ entries: await community.auditLog() });
      }

      // ---- community feed (FEED_ENABLED, mirrors server/main.py) ----
      if (path.startsWith("/api/community/") || path.startsWith("/api/admin/community/")) {
        const service = needFeed();
        needCommunity();

        if (path === "/api/community/feed" && method === "GET") {
          const params = new URL(request.url).searchParams;
          return json(await service.feed(await optionalCommunityUser(request), {
            campusId: params.get("campus"),
            tab: params.get("tab") ?? "recommend",
            type: params.get("type"),
            q: params.get("q"),
          }));
        }
        if (path === "/api/community/rules" && method === "GET") return json(service.rules());
        if (path === "/api/community/me" && method === "GET") {
          const user = await community.userFromToken(communityToken(request));
          return json(await service.myCommunity(user));
        }
        if (path === "/api/community/merchant" && method === "GET") {
          const user = await community.userFromToken(communityToken(request));
          return json({ merchant: await service.myMerchant(user) });
        }
        const feedPostDetail = path.match(/^\/api\/community\/posts\/([^/]+)$/);
        if (feedPostDetail && method === "GET") {
          return json(await service.postDetail(feedPostDetail[1], await optionalCommunityUser(request)));
        }
        if (path === "/api/community/posts" && method === "POST") {
          const body = await readBody(request);
          if (client) limited(client);
          const user = await community.userFromToken(communityToken(request));
          return json(await service.createPost(user, body));
        }
        const feedComments = path.match(/^\/api\/community\/posts\/([^/]+)\/comments$/);
        if (feedComments && method === "POST") {
          const body = await readBody(request);
          if (client) limited(client);
          const user = await community.userFromToken(communityToken(request));
          return json(await service.addComment(user, feedComments[1], body));
        }
        const feedPostReply = path.match(/^\/api\/community\/posts\/([^/]+)\/reply$/);
        if (feedPostReply && method === "POST") {
          const body = await readBody(request);
          const user = await community.userFromToken(communityToken(request));
          return json(await service.replyPostSuggestion(user, feedPostReply[1], body.body));
        }
        const feedPostSuggestion = path.match(/^\/api\/community\/posts\/([^/]+)\/suggestion-status$/);
        if (feedPostSuggestion && method === "POST") {
          const body = await readBody(request);
          const user = await community.userFromToken(communityToken(request));
          return json(await service.setPostSuggestion(user, feedPostSuggestion[1], body.status));
        }
        const feedPostReact = path.match(/^\/api\/community\/posts\/([^/]+)\/react$/);
        if (feedPostReact && method === "POST") {
          const body = await readBody(request);
          const user = await community.userFromToken(communityToken(request));
          return json(await service.react(user, "post", feedPostReact[1], body.kind));
        }
        const feedCommentReply = path.match(/^\/api\/community\/comments\/([^/]+)\/reply$/);
        if (feedCommentReply && method === "POST") {
          const body = await readBody(request);
          const user = await community.userFromToken(communityToken(request));
          return json(await service.replyComment(user, feedCommentReply[1], body.body));
        }
        const feedCommentStatus = path.match(/^\/api\/community\/comments\/([^/]+)\/status$/);
        if (feedCommentStatus && method === "POST") {
          const body = await readBody(request);
          const user = await community.userFromToken(communityToken(request));
          return json(await service.setCommentSuggestion(user, feedCommentStatus[1], body.status));
        }
        const feedCommentReact = path.match(/^\/api\/community\/comments\/([^/]+)\/react$/);
        if (feedCommentReact && method === "POST") {
          const body = await readBody(request);
          const user = await community.userFromToken(communityToken(request));
          return json(await service.react(user, "comment", feedCommentReact[1], body.kind));
        }
        if (path === "/api/community/reports" && method === "POST") {
          const body = await readBody(request);
          if (client) limited(client);
          const user = await community.userFromToken(communityToken(request));
          return json(await service.reportContent(user, body));
        }
        if (path === "/api/community/follows" && method === "POST") {
          const body = await readBody(request);
          const user = await community.userFromToken(communityToken(request));
          return json(await service.toggleFollow(user, body.targetType, body.targetId));
        }
        if (path === "/api/community/appeals" && method === "POST") {
          const body = await readBody(request);
          const user = await community.userFromToken(communityToken(request));
          return json(await service.createAppeal(user, body.actionId, body.reason));
        }

        if (path === "/api/admin/community/overview" && method === "GET") {
          await community.adminFromToken(adminToken(request));
          return json(await service.adminOverview());
        }
        if ((path === "/api/admin/community/queue" || path === "/api/admin/community/posts") && method === "GET") {
          await community.adminFromToken(adminToken(request));
          const status = new URL(request.url).searchParams.get("status") ?? "pending";
          return json(await service.adminQueue(status));
        }
        if (path === "/api/admin/community/reports" && method === "GET") {
          await community.adminFromToken(adminToken(request));
          const status = new URL(request.url).searchParams.get("status") ?? "open";
          return json(await service.adminReports(status));
        }
        const feedReportResolve = path.match(/^\/api\/admin\/community\/reports\/([^/]+)\/resolve$/);
        if (feedReportResolve && method === "POST") {
          const body = await readBody(request);
          await community.adminFromToken(adminToken(request));
          return json(await service.adminResolveReport(feedReportResolve[1], body.action, body.note));
        }
        if (path === "/api/admin/community/merchants" && method === "GET") {
          await community.adminFromToken(adminToken(request));
          return json(await service.adminMerchants());
        }
        if (path === "/api/admin/community/merchants" && method === "POST") {
          const body = await readBody(request);
          await community.adminFromToken(adminToken(request));
          return json(await service.adminSaveMerchant(body.email, body.vendorId, body.name));
        }
        const feedMerchantStatus = path.match(/^\/api\/admin\/community\/merchants\/([^/]+)\/status$/);
        if (feedMerchantStatus && method === "POST") {
          const body = await readBody(request);
          await community.adminFromToken(adminToken(request));
          return json(await service.adminSetMerchantStatus(feedMerchantStatus[1], body.status));
        }
        if (path === "/api/admin/community/appeals" && method === "GET") {
          await community.adminFromToken(adminToken(request));
          const status = new URL(request.url).searchParams.get("status") ?? "open";
          return json(await service.adminAppeals(status));
        }
        const feedAppealResolve = path.match(/^\/api\/admin\/community\/appeals\/([^/]+)\/resolve$/);
        if (feedAppealResolve && method === "POST") {
          const body = await readBody(request);
          await community.adminFromToken(adminToken(request));
          return json(await service.adminResolveAppeal(feedAppealResolve[1], body.outcome, body.note));
        }
        if (path === "/api/admin/community/users" && method === "GET") {
          await community.adminFromToken(adminToken(request));
          const q = new URL(request.url).searchParams.get("q");
          return json(await service.adminUsers(q));
        }
        const feedUserPenalty = path.match(/^\/api\/admin\/community\/users\/([^/]+)\/penalty$/);
        if (feedUserPenalty && method === "POST") {
          const body = await readBody(request);
          await community.adminFromToken(adminToken(request));
          return json(await service.adminUserPenalty(feedUserPenalty[1], body.action, body.days, body.reason));
        }
        if (path === "/api/admin/community/audit" && method === "GET") {
          await community.adminFromToken(adminToken(request));
          const raw = new URL(request.url).searchParams.get("limit") ?? "120";
          const limit = /^\d+$/.test(raw) ? Math.min(200, Math.max(1, Number(raw))) : 120;
          return json({ entries: await service.adminAudit(limit) });
        }
        const feedReview = path.match(/^\/api\/admin\/community\/posts\/([^/]+)\/review$/);
        if (feedReview && method === "POST") {
          const body = await readBody(request);
          await community.adminFromToken(adminToken(request));
          return json(await service.adminReviewPost(feedReview[1], body.action, body.reason, body.note));
        }
      }

      const readMatch = path.match(/^\/api\/rooms\/([A-Z2-9]{6})$/);
      if (readMatch && method === "GET") return json({ room: await service.read(readMatch[1], tokenOf(request)) });
      if (path === "/api/rooms" && method === "POST") {
        if (client) limited(client);
        const body = await readBody(request);
        return json({ room: await service.create(tokenOf(request), body.name ?? "饭搭子", body.filters, body.requestId, body.theme) });
      }
      const act = path.match(/^\/api\/rooms\/([A-Z2-9]{6})\/(join|start|choose|replay|leave)$/);
      if (act && method === "POST") {
        const [, code, action] = act;
        const token = tokenOf(request);
        if (action === "join" && client) limited(client);
        const body = await readBody(request);
        let room;
        if (action === "join") room = await service.join(code, token, body.name ?? "饭搭子");
        else if (action === "start") room = await service.start(code, token, body.round, body.filters);
        else if (action === "choose") room = await service.choose(code, token, body.round, body.restaurantId, body.vote);
        else if (action === "replay") room = await service.replay(code, token, body.round);
        else room = await service.leave(code, token, body.round);
        return json({ room });
      }
      throw new Problem("接口不存在", 404, "NOT_FOUND");
    } catch (e) {
      const known = e instanceof Problem || e instanceof CommunityProblem;
      const payload = known
        ? { error: e.message, code: e.code }
        : { error: "服务暂时忙，请稍后重试", code: "SERVER_ERROR" };
      if (requestId) payload.requestId = requestId;
      const headers = known && e.status === 429 && e.retryAfter !== undefined
        ? { "retry-after": String(e.retryAfter) }
        : {};
      return json(payload, known ? e.status ?? 400 : 500, headers);
    }
  };
}
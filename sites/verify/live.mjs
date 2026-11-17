// Live acceptance of the deployed Qoder Site over plain HTTP.
// The Sites gateway rejects headless browsers (BOT_DETECTED), so this exercises the
// authoritative JSON API the frontend calls, including the two concurrency
// invariants that depend on conditional-write semantics.
//
//   SITE_URL=https://<host> node sites/verify/live.mjs
const BASE = (process.env.SITE_URL ?? "https://tonight-eats-c1xtkz8121y.qoder.zone").replace(/\/$/, "");
const API = `${BASE}/functions/v1/app/api`;
const headers = (tk) => ({
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36",
  origin: BASE,
  referer: `${BASE}/`,
  ...(tk ? { "x-device-token": tk } : {}),
  "content-type": "application/json",
});
const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");
const token = () => hex(32);
const rid = () => hex(16);
const call = async (tk, path, body) => {
  const r = await fetch(API + path, { method: body ? "POST" : "GET", headers: headers(tk), body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const report = [];
const check = (n, ok, d = "") => {
  report.push(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`);
  if (!ok) process.exitCode = 1;
};

const health = await fetch(`${API}/health`, { headers: headers() }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
check("部署健康检查", health.status === 200 && health.body?.status === "ok", JSON.stringify(health.body));

// Full two-person flow
const A = token(), B = token(), C = token();
const theme = { recipeId: "tomato-egg-noodles", name: "番茄鸡蛋面" };
const created = await call(A, "/rooms", { name: "验收甲", requestId: rid(), filters: { deckSize: 6 }, theme });
const code = created.body?.room?.code;
check("创建房间", created.status === 200 && /^[A-Z2-9]{6}$/.test(code ?? ""), code);
check("房间主题创建", created.body?.room?.theme?.recipeId === theme.recipeId, JSON.stringify(created.body?.room?.theme));
const joined = await call(B, `/rooms/${code}/join`, { name: "验收乙" });
check("第二人加入", joined.body?.room?.memberCount === 2);
check("房间主题对第二人可见", joined.body?.room?.theme?.name === theme.name, JSON.stringify(joined.body?.room?.theme));
const deck = (await call(A, `/rooms/${code}/start`, { round: 1, filters: { deckSize: 6 } })).body?.room?.restaurants.map((r) => r.id) ?? [];
check("服务端发牌", deck.length === 6, `deck=${deck.length}`);
const partnerKeys = Object.keys((await call(B, `/rooms/${code}`)).body?.room?.partner ?? {}).sort().join(",");
check("对方票面不外泄", partnerKeys === "name,replayReady,submitted", partnerKeys);
const third = await call(C, `/rooms/${code}/join`, { name: "第三人" });
check("第三人满房被拒", third.status === 409 && third.body?.code === "ROOM_FULL", `${third.status} ${third.body?.code}`);
const ooo = await call(B, `/rooms/${code}/choose`, { round: 1, restaurantId: deck[2], vote: true });
check("乱序投票被拒", ooo.status === 409 && ooo.body?.code === "OUT_OF_ORDER", `${ooo.status} ${ooo.body?.code}`);
const vote = async (tk, pattern) => {
  for (let i = 0; i < pattern.length; i++) await call(tk, `/rooms/${code}/choose`, { round: 1, restaurantId: deck[i], vote: pattern[i] });
};
await vote(A, [true, true, true, false, false, false]);
await vote(B, [false, true, true, false, true, false]);
const rA = (await call(A, `/rooms/${code}`)).body.room;
const rB = (await call(B, `/rooms/${code}`)).body.room;
check("完成阶段", rA.phase === "complete", rA.phase);
check("交集正确", (rA.result?.matches ?? []).length === 2, JSON.stringify(rA.result?.matches));
check("抽中属于交集", (rA.result?.matches ?? []).includes(rA.result?.chosen), rA.result?.chosen);
check("双方同结果", JSON.stringify(rA.result) === JSON.stringify(rB.result));
check("改票被拒", (await call(A, `/rooms/${code}/choose`, { round: 1, restaurantId: deck[0], vote: false })).body?.code === "CHOICE_LOCKED");
await call(A, `/rooms/${code}/replay`, { round: 1 });
check("双方重开进入第 2 轮", (await call(B, `/rooms/${code}/replay`, { round: 1 })).body?.room?.round === 2);
check("旧轮次投票被拒", (await call(A, `/rooms/${code}/choose`, { round: 1, restaurantId: deck[0], vote: true })).body?.code === "STALE_ROUND");

// Privacy ingress + deployed bundle prefix
const ingress = await fetch(`${BASE}/rest/v1/seats?select=*`).then(async (r) => {
  const text = await r.text().catch(() => "");
  return { status: r.status, leaks: text.includes("occupant_hash") || text.trim().startsWith("[") };
});
check("匿名直连数据库被拒", !(ingress.status === 200 && ingress.leaks), JSON.stringify(ingress));
const html = await fetch(`${BASE}/`).then((r) => r.text());
const asset = html.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1];
check("公网前端使用 Sites 接口前缀", Boolean(asset) && (await fetch(BASE + asset).then((r) => r.text())).includes("/functions/v1/app/api"));

// A. concurrent joins
{
  const host = token(), g1 = token(), g2 = token();
  const room = (await call(host, "/rooms", { name: "抢座房主", requestId: rid(), filters: { deckSize: 6 } })).body.room.code;
  const [j1, j2] = await Promise.all([call(g1, `/rooms/${room}/join`, { name: "客人一" }), call(g2, `/rooms/${room}/join`, { name: "客人二" })]);
  const ok = [j1, j2].filter((x) => x.status === 200).length;
  const full = [j1, j2].filter((x) => x.status === 409 && x.body?.code === "ROOM_FULL").length;
  const members = (await call(host, `/rooms/${room}`)).body.room.memberCount;
  check("并发抢座恰好一人成功", ok === 1 && full === 1 && members === 2, `ok=${ok} full=${full} members=${members}`);
}
// B. concurrent last votes
{
  const host = token(), guest = token();
  const room = (await call(host, "/rooms", { name: "尾票房主", requestId: rid(), filters: { deckSize: 6 } })).body.room.code;
  await call(guest, `/rooms/${room}/join`, { name: "尾票客人" });
  const d = (await call(host, `/rooms/${room}/start`, { round: 1, filters: { deckSize: 6 } })).body.room.restaurants.map((r) => r.id);
  for (let i = 0; i < 5; i++) {
    await call(host, `/rooms/${room}/choose`, { round: 1, restaurantId: d[i], vote: true });
    await call(guest, `/rooms/${room}/choose`, { round: 1, restaurantId: d[i], vote: true });
  }
  const [h, g] = await Promise.all([
    call(host, `/rooms/${room}/choose`, { round: 1, restaurantId: d[5], vote: true }),
    call(guest, `/rooms/${room}/choose`, { round: 1, restaurantId: d[5], vote: true }),
  ]);
  const rh = (await call(host, `/rooms/${room}`)).body.room;
  const rg = (await call(guest, `/rooms/${room}`)).body.room;
  check("并发最后一票单结果", h.status === 200 && g.status === 200 && rh.phase === "complete" && JSON.stringify(rh.result) === JSON.stringify(rg.result));
}

console.log(report.join("\n"));
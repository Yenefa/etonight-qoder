// Non-destructive readiness check for the production community backend.
// It never sends email, creates submissions or changes data by default.
//
//   SITE_URL=https://... node sites/verify/community-live.mjs
//   SITE_URL=https://... ADMIN_PASSCODE='...' node sites/verify/community-live.mjs
//
// Optional (explicitly opt-in):
//   SEND_OTP=1 COMMUNITY_OTP_EMAIL=you@example.com
//   COMMUNITY_OTP_EMAIL=you@example.com COMMUNITY_OTP_CODE=123456
//
// Exit code 1 when a required production capability is not ready.
const BASE = (process.env.SITE_URL ?? "https://tonight-eats-c1xtkz8121y.qoder.zone").replace(/\/$/, "");
// Sites uses the function prefix; local smoke tests can point at the Python /api.
const API = (process.env.COMMUNITY_API_BASE ?? `${BASE}/functions/v1/app/api`).replace(/\/$/, "");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36";
const headers = {
  "user-agent": UA,
  origin: BASE,
  referer: `${BASE}/`,
  "content-type": "application/json",
};
const report = [];
let failed = false;
const add = (status, name, detail = "") => {
  report.push(`${status.padEnd(7)}  ${name}${detail ? `  — ${detail}` : ""}`);
  if (status === "FAIL" || status === "BLOCKED") failed = true;
};
const json = async (path, init = {}) => {
  const response = await fetch(`${API}${path}`, { headers, ...init });
  const body = await response.json().catch(() => null);
  return { status: response.status, body, headers: response.headers };
};
const page = async (path) => {
  const response = await fetch(`${BASE}${path}`, { headers: { "user-agent": UA } });
  return { status: response.status, body: await response.text().catch(() => "") };
};

// Live room API is the deployment canary; community checks come next.
const health = await json("/health");
add(
  health.status === 200 && health.body?.status === "ok" ? "PASS" : "FAIL",
  "主站 health",
  JSON.stringify(health.body),
);

const communityPage = await page("/community.html");
const adminPage = await page("/admin.html");
add(communityPage.status === 200 ? "PASS" : "FAIL", "GET /community.html", String(communityPage.status));
add(adminPage.status === 200 ? "PASS" : "FAIL", "GET /admin.html", String(adminPage.status));

const communityLinksOk =
  communityPage.body.includes('href="/admin.html"') && !/href="\/admin"/.test(communityPage.body);
const adminLinksOk =
  adminPage.body.includes('href="/community.html"') && !/href="\/community"/.test(adminPage.body);
add(
  communityLinksOk ? "PASS" : "FAIL",
  "社区页管理入口指向 .html",
  communityLinksOk ? "" : "仍指向 /admin；发布链接修复后再跑",
);
add(
  adminLinksOk ? "PASS" : "FAIL",
  "后台返回共建页指向 .html",
  adminLinksOk ? "" : "仍指向 /community；发布链接修复后再跑",
);

for (const path of ["/community", "/admin"]) {
  const result = await page(path);
  add(
    result.status === 200 || result.status === 301 || result.status === 302 ? "PASS" : "WARN",
    `GET ${path}`,
    result.status === 404 ? "404；Sites 无扩展名重写，请用 .html 或配置重写" : String(result.status),
  );
}

// Admin readiness. A wrong passcode distinguishes "configured" (403) from
// "not configured" (503) without guessing the real secret.
let adminToken = "";
if (process.env.ADMIN_PASSCODE) {
  const login = await json("/admin/login", {
    method: "POST",
    body: JSON.stringify({ passcode: process.env.ADMIN_PASSCODE }),
  });
  if (login.status === 503) {
    add("BLOCKED", "后台登录", login.body?.code ?? String(login.status));
  } else if (login.status === 403) {
    add("FAIL", "后台登录", "ADMIN_PASSCODE 不正确");
  } else if (login.status === 200 && login.body?.token) {
    adminToken = login.body.token;
    add("PASS", "后台登录", "已取得 24h 会话");
  } else {
    add("FAIL", "后台登录", `${login.status} ${JSON.stringify(login.body)}`);
  }
} else {
  const probe = await json("/admin/login", {
    method: "POST",
    body: JSON.stringify({ passcode: "__readiness_probe__" }),
  });
  if (probe.status === 503) add("BLOCKED", "后台登录", probe.body?.code ?? "ADMIN_NOT_CONFIGURED");
  else if (probe.status === 403) add("INFO", "后台登录", "已配置；未提供 ADMIN_PASSCODE，跳过登录");
  else add("FAIL", "后台登录", `${probe.status} ${JSON.stringify(probe.body)}`);
}

if (adminToken) {
  const adminHeaders = { ...headers, "x-admin-token": adminToken };
  for (const [path, name] of [
    ["/admin/me", "后台会话"],
    ["/admin/submissions", "提交列表"],
    ["/admin/campaigns", "活动列表"],
    ["/admin/audit", "审计日志"],
  ]) {
    const result = await fetch(`${API}${path}`, { headers: adminHeaders }).then(async (response) => ({
      status: response.status,
      body: await response.json().catch(() => null),
    }));
    add(result.status === 200 ? "PASS" : "FAIL", `GET ${path}`, `${result.status} ${name}`);
  }
}

// OTP checks are opt-in to avoid sending unsolicited production email.
const otpEmail = process.env.COMMUNITY_OTP_EMAIL;
const otpCode = process.env.COMMUNITY_OTP_CODE;
let userToken = "";
if (otpEmail && otpCode) {
  const verify = await json("/auth/verify", {
    method: "POST",
    body: JSON.stringify({ email: otpEmail, code: otpCode }),
  });
  if (verify.status === 200 && verify.body?.token) {
    userToken = verify.body.token;
    add("PASS", "OTP 校验", `积分 ${verify.body.points ?? "?"}`);
  } else {
    add("FAIL", "OTP 校验", `${verify.status} ${JSON.stringify(verify.body)}`);
  }
} else if (otpEmail && process.env.SEND_OTP === "1") {
  const request = await json("/auth/request-code", {
    method: "POST",
    body: JSON.stringify({ email: otpEmail }),
  });
  if (request.status === 503) add("BLOCKED", "OTP 发信", request.body?.code ?? "EMAIL_NOT_CONFIGURED");
  else if (request.status === 200) add("PASS", "OTP 发信", "已发送；用 COMMUNITY_OTP_CODE 复跑校验");
  else add("FAIL", "OTP 发信", `${request.status} ${JSON.stringify(request.body)}`);
} else {
  add("INFO", "OTP 发信", "未发送；设置 COMMUNITY_OTP_EMAIL + SEND_OTP=1 可检查");
}

if (userToken) {
  const userHeaders = { ...headers, "x-community-token": userToken };
  for (const path of ["/auth/me", "/my/submissions"]) {
    const result = await fetch(`${API}${path}`, { headers: userHeaders }).then(async (response) => ({
      status: response.status,
      body: await response.json().catch(() => null),
    }));
    add(result.status === 200 ? "PASS" : "FAIL", `GET ${path}`, String(result.status));
  }
  const sign = await fetch(`${API}/uploads`, {
    method: "POST",
    headers: userHeaders,
    body: JSON.stringify({ type: "image/png", size: 68 }),
  }).then(async (response) => ({ status: response.status, body: await response.json().catch(() => ({})) }));
  if (sign.status === 503) add("BLOCKED", "Storage 签名", sign.body?.code ?? "STORAGE_NOT_CONFIGURED");
  else if (sign.status === 201 && (sign.body?.uploadUrl || sign.body?.url || sign.body?.signedUrl))
    add("PASS", "Storage 签名", `photoId=${sign.body.photoId}`);
  else add("FAIL", "Storage 签名", `${sign.status} ${JSON.stringify(sign.body)}`);
}

console.log(`\nCommunity production readiness · ${BASE}\n`);
console.log(report.join("\n"));
console.log(
  [
    "",
    "说明：",
    "- 本脚本默认不发送邮件、不创建提交、不修改数据；OTP/上传需显式提供邮箱或验证码。",
    "- 人工双机闭环、照片上传与后台审批步骤见 docs/社区生产配置清单.md。",
    failed ? "- 结果：仍有 BLOCKED/FAIL，当前不满足生产闭环。" : "- 结果：就绪检查通过。",
  ].join("\n"),
);
process.exitCode = failed ? 1 : 0;

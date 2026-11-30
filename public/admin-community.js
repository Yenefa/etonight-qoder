(() => {
  const API = location.hostname.endsWith(".qoder.website") || location.hostname.endsWith(".qoder.zone")
    ? "/functions/v1/app/api"
    : "/api";
  const TOKEN_KEY = "te-admin-token";
  const $ = (id) => document.getElementById(id);
  const state = {
    token: (() => { try { return localStorage.getItem(TOKEN_KEY) || ""; } catch { return ""; } })(),
    tab: "overview",
    queueStatus: "pending",
    queueType: "",
    queueRisk: "",
    queueQuery: "",
    reportStatus: "open",
  };
  const MERCHANT_STATUS = { verified: "已认证", suspended: "已暂停", revoked: "已取消", pending: "待审核" };
  const esc = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

  function fmtTime(ts) {
    if (!ts) return "";
    return new Date(Number(ts) * 1000).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  }

  function notice(element, message, type = "error") {
    element.textContent = message;
    element.className = `notice ${type}`;
  }

  function hideNotice(element) {
    element.classList.add("hidden");
  }

  function toast(message, type = "") {
    const el = $("toast");
    el.textContent = message;
    el.className = `toast ${type}`;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => el.classList.add("hidden"), 3200);
  }

  async function api(path, { method = "GET", body } = {}) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (state.token) headers["x-admin-token"] = state.token;
    const response = await fetch(API + path, {
      method,
      headers,
      credentials: "same-origin",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401) {
        state.token = "";
        try { localStorage.removeItem(TOKEN_KEY); } catch {}
      }
      throw new Error(data.error || "操作失败");
    }
    return data;
  }

  function setLoggedIn(loggedIn) {
    $("login-card").classList.toggle("hidden", loggedIn);
    $("dashboard").classList.toggle("hidden", !loggedIn);
    $("logout").classList.toggle("hidden", !loggedIn);
    $("admin-state").textContent = loggedIn ? "已登录 · 管理员" : "未登录";
    $("admin-state").classList.toggle("ok", loggedIn);
  }

  async function login() {
    hideNotice($("login-notice"));
    try {
      const data = await api("/admin/login", { method: "POST", body: { passcode: $("passcode").value } });
      state.token = data.token || "";
      try { localStorage.setItem(TOKEN_KEY, state.token); } catch {}
      $("passcode").value = "";
      await switchTab("overview");
      setLoggedIn(true);
      await loadQueue();
      await loadReports();
      await loadMerchants();
      await loadAppeals();
    } catch (error) {
      notice($("login-notice"), error.message, "error");
      $("login-notice").classList.remove("hidden");
    }
  }

  async function loadOverview() {
    try {
      const data = await api("/admin/community/overview");
      $("kpi-pending").textContent = data.pending;
      $("kpi-reports").textContent = data.openReports;
      $("kpi-merchants").textContent = data.merchants;
      $("kpi-posts").textContent = data.posts;
      $("kpi-adopted").textContent = data.suggestionsAdopted;
      $("kpi-actions").textContent = data.todayActions;
      $("overview-updated").textContent = fmtTime(data.serverTime);
      $("nav-queue").textContent = data.pending;
      $("nav-reports").textContent = data.openReports;
      $("nav-merchants").textContent = data.merchants;
      const weekly = Array.isArray(data.weekly) ? data.weekly : [];
      const max = Math.max(1, ...weekly.map((item) => Math.max(item.posts, item.actions)));
      $("health-bars").innerHTML = weekly.length
        ? `<div class="health-bars-legend"><span><i class="bar-posts"></i>发布</span><span><i class="bar-actions"></i>处置</span></div>` +
          weekly.map((item) => `
            <div class="health-day" title="${esc(item.label)}：发布 ${item.posts} / 处置 ${item.actions}">
              <div class="health-bar-pair">
                <i class="bar-posts" style="height:${Math.max(4, Math.round((item.posts / max) * 46))}px"></i>
                <i class="bar-actions" style="height:${Math.max(4, Math.round((item.actions / max) * 46))}px"></i>
              </div>
              <span>${esc(item.label)}</span>
            </div>
          `).join("")
        : `<div class="empty">暂无健康数据</div>`;
    } catch (error) {
      toast(error.message, "error");
    }
  }

  function riskFlags(post) {
    const flags = Array.isArray(post.riskFlags) ? post.riskFlags : [];
    const labels = {
      new_merchant: "新商家首帖",
      price_low: "价格低于同品类",
      media_missing: "缺少图片",
    };
    return flags.map((flag) => {
      if (flag.startsWith("sensitive")) return `敏感词：${flag.split(":").slice(1).join(":") || ""}`;
      return labels[flag] || flag;
    });
  }

  function contextHtml(post) {
    const ctx = post.adminContext;
    if (!ctx) return "";
    const author = ctx.authorHistory || {};
    const merchant = ctx.merchantHistory;
    const prices = ctx.priceBenchmark || [];
    const actions = ctx.recentActions || [];
    const penalty = author.lastPenalty;
    return `
      <div class="review-context">
        <div class="context-block">
          <h4>作者上下文</h4>
          <p>${esc(author.nickname || "同学")} · ${esc(author.email || "")} · 加入 ${fmtTime(author.createdAt)}</p>
          <p>帖子 ${author.postCount ?? 0} · 评论 ${author.commentCount ?? 0}${penalty ? ` · 最近处罚：${esc(penalty.action)}${penalty.until ? ` 至 ${fmtTime(penalty.until)}` : ""}` : " · 无处罚记录"}</p>
        </div>
        ${merchant ? `<div class="context-block">
          <h4>商家最近记录</h4>
          <p>${esc(merchant.name)} · ${esc(merchant.status)} · 认证于 ${fmtTime(merchant.verifiedAt)}</p>
          <div class="context-list">${(merchant.recentPosts || []).length ? merchant.recentPosts.map((item) => `<span>${esc(item.title)} · ${esc(item.status)}</span>`).join("") : "<span>暂无历史内容</span>"}</div>
        </div>` : ""}
        ${prices.length ? `<div class="context-block">
          <h4>同品类价格参考</h4>
          <div class="context-list">${prices.map((item) => `<span>${esc(item.name)} · ${item.price}${item.priceMax ? `–${item.priceMax}` : ""} 元</span>`).join("")}</div>
        </div>` : ""}
        <div class="context-block">
          <h4>最近处置</h4>
          <div class="context-list">${actions.length ? actions.map((item) => `<span>${esc(item.action)} · ${fmtTime(item.created_at)}</span>`).join("") : "<span>暂无处置记录</span>"}</div>
        </div>
      </div>
    `;
  }

  function queueCard(post) {
    const flags = riskFlags(post);
    const media = post.media || [];
    return `
      <article class="review-card" data-post-id="${esc(post.id)}">
        <div class="review-head">
          <span class="kind-pill">${esc(post.typeLabel)}</span>
          <strong>${esc(post.title)}</strong>
          <span class="id">${esc(post.id)}</span>
        </div>
        <div class="review-meta">
          <span>${esc(post.author?.nickname || "同学")} · ${esc(post.author?.email || "")}</span>
          <span>${esc(post.merchant?.name || post.vendor?.name || "未关联商家")}</span>
          <span>${esc(post.campusName)}</span>
          <span>${fmtTime(post.createdAt)}</span>
        </div>
        <p class="review-body">${esc(post.body)}</p>
        ${media.length ? `<div class="review-media">${media.map((item) => `<img src="${esc(item.url)}" alt="" />`).join("")}</div>` : ""}
        ${post.offer ? `<div class="review-offer">
          <div><span>优惠</span><b>${esc(post.offer.dealTitle)}</b></div>
          <div><span>现价 / 原价</span><b>${post.offer.price} / ${post.offer.originalPrice ?? "—"}</b></div>
          <div><span>有效期</span><b>${fmtTime(post.offer.validFrom)} — ${fmtTime(post.offer.validUntil)}</b></div>
          <div><span>限量 / 用法</span><b>${post.offer.quotaPerDay ? `${post.offer.quotaPerDay} 份/天` : "未设"} · ${esc(post.offer.usage)}</b></div>
        </div>` : ""}
        <div class="risk-box">
          <h3>风险提示</h3>
          <div class="flags">${flags.length ? flags.map((flag) => `<span>${esc(flag)}</span>`).join("") : `<span class="ok">未触发风险信号</span>`}</div>
        </div>
        ${contextHtml(post)}
        <div class="review-actions">
          <button class="btn btn-primary" type="button" data-review="approve" data-id="${esc(post.id)}">通过并发布</button>
          <button class="btn btn-secondary" type="button" data-review="changes" data-id="${esc(post.id)}">要求修改</button>
          <button class="btn btn-ghost" type="button" data-review="author_only" data-id="${esc(post.id)}">仅作者可见</button>
          <button class="btn btn-danger" type="button" data-review="remove" data-id="${esc(post.id)}">删除并通知</button>
        </div>
        ${post.reviewNote ? `<p class="review-note">上次备注：${esc(post.reviewNote)}</p>` : ""}
      </article>
    `;
  }

  async function loadQueue() {
    try {
      const params = new URLSearchParams({ status: state.queueStatus });
      if (state.queueType) params.set("type", state.queueType);
      if (state.queueRisk) params.set("risk", state.queueRisk);
      if (state.queueQuery) params.set("q", state.queueQuery);
      const data = await api(`/admin/community/queue?${params.toString()}`);
      $("queue-count").textContent = `${data.posts.length} 条`;
      $("queue-list").innerHTML = data.posts.length
        ? data.posts.map(queueCard).join("")
        : `<div class="empty">这个状态下没有内容。<br />商家提交优惠/新品后会进入“待审核”。</div>`;
    } catch (error) {
      $("queue-list").innerHTML = `<div class="empty">${esc(error.message)}</div>`;
    }
  }

  function reportCard(report) {
    const target = report.target;
    return `
      <article class="report-card">
        <div class="review-head">
          <span class="priority ${esc(report.priority)}">${esc(report.priority)}</span>
          <span class="kind-pill">${esc(report.reasonLabel)}</span>
          <strong>${esc(target?.postTitle || target?.title || report.targetId)}</strong>
          <span class="id">${esc(report.id)}</span>
        </div>
        <p>${esc(report.detail || "举报人未补充说明。")}</p>
        <div class="report-target">
          ${target ? `${target.type === "post" ? "帖子" : "评论"}：${esc(target.title)} · 状态 ${esc(target.status)}` : "目标内容已不存在"}
        </div>
        <div class="report-meta">
          <span>举报人：${esc(report.reporter?.nickname || "")} · ${esc(report.reporter?.email || "")}</span>
          <span>${fmtTime(report.createdAt)}</span>
        </div>
        <div class="report-actions">
          <button class="btn btn-secondary" type="button" data-report-result="dismiss" data-id="${esc(report.id)}">驳回举报</button>
          <button class="btn btn-danger" type="button" data-report-result="remove" data-id="${esc(report.id)}">删除内容</button>
        </div>
      </article>
    `;
  }

  async function loadReports() {
    try {
      const data = await api(`/admin/community/reports?status=${encodeURIComponent(state.reportStatus)}`);
      $("report-list").innerHTML = data.reports.length
        ? data.reports.map(reportCard).join("")
        : `<div class="empty">这个状态下没有举报。食品安全、隐私和人身攻击会优先出现。</div>`;
    } catch (error) {
      $("report-list").innerHTML = `<div class="empty">${esc(error.message)}</div>`;
    }
  }

  function merchantRow(merchant) {
    return `
      <div class="merchant-row">
        <div class="who">
          <strong>${esc(merchant.name)} <span class="status ${esc(merchant.status)}">${esc(MERCHANT_STATUS[merchant.status] || merchant.status)}</span></strong>
          <span>${esc(merchant.vendor_id)} · ${esc(merchant.owner_email)} · ${esc(merchant.owner_nickname || "")}</span>
        </div>
        <div class="actions">
          ${merchant.status !== "verified" ? `<button class="btn btn-secondary" type="button" data-merchant-status="verified" data-id="${esc(merchant.id)}">认证</button>` : ""}
          ${merchant.status === "verified" ? `<button class="btn btn-ghost" type="button" data-merchant-status="suspended" data-id="${esc(merchant.id)}">暂停</button>` : ""}
          <button class="btn btn-danger" type="button" data-merchant-status="revoked" data-id="${esc(merchant.id)}">取消认证</button>
        </div>
      </div>
    `;
  }

  async function loadMerchants() {
    try {
      const data = await api("/admin/community/merchants");
      $("merchant-list").innerHTML = data.merchants.length
        ? data.merchants.map(merchantRow).join("")
        : `<div class="empty">还没有认证商家。</div>`;
    } catch (error) {
      $("merchant-list").innerHTML = `<div class="empty">${esc(error.message)}</div>`;
    }
  }

  function appealRow(appeal) {
    return `
      <article class="report-card">
        <div class="review-head">
          <span class="kind-pill">${esc(appeal.action)}</span>
          <strong>${esc(appeal.user_nickname || appeal.user_email)}</strong>
          <span class="id">${esc(appeal.id)}</span>
        </div>
        <p>${esc(appeal.reason)}</p>
        <div class="report-target">${esc(appeal.target_type)} · ${esc(appeal.target_id)}${appeal.action_note ? ` · 原备注：${esc(appeal.action_note)}` : ""}</div>
        <div class="report-meta"><span>${esc(appeal.user_email)}</span><span>${fmtTime(appeal.created_at)}</span></div>
        <div class="report-actions">
          <button class="btn btn-secondary" type="button" data-appeal-result="uphold" data-id="${esc(appeal.id)}">维持原处理</button>
          <button class="btn btn-primary" type="button" data-appeal-result="overturn" data-id="${esc(appeal.id)}">撤销并恢复</button>
        </div>
      </article>
    `;
  }

  async function loadAppeals() {
    try {
      const data = await api("/admin/community/appeals?status=open");
      $("appeal-list").innerHTML = data.appeals.length
        ? data.appeals.map(appealRow).join("")
        : `<div class="empty">没有待处理申诉。</div>`;
      $("nav-appeals").textContent = data.appeals.length;
    } catch (error) {
      $("appeal-list").innerHTML = `<div class="empty">${esc(error.message)}</div>`;
    }
  }

  function userStatus(user) {
    if (user.banned) return `<span class="status suspended">封禁</span>`;
    if (user.mutedUntil && user.mutedUntil * 1000 > Date.now()) {
      return `<span class="status pending">禁言至 ${fmtTime(user.mutedUntil)}</span>`;
    }
    return `<span class="status verified">正常</span>`;
  }

  function userRow(user) {
    const restricted = user.banned || (user.mutedUntil && user.mutedUntil * 1000 > Date.now());
    return `
      <div class="merchant-row">
        <div class="who">
          <strong>${esc(user.nickname)} ${userStatus(user)}</strong>
          <span>${esc(user.email)} · 帖子 ${user.postCount} · 评论 ${user.commentCount}${user.lastPenalty ? ` · 最近处罚 ${fmtTime(user.lastPenalty)}` : ""}</span>
        </div>
        <div class="actions">
          <button class="btn btn-ghost" type="button" data-user-penalty="warn" data-id="${esc(user.id)}">警告</button>
          ${restricted
            ? `<button class="btn btn-secondary" type="button" data-user-penalty="unban" data-id="${esc(user.id)}">解除限制</button>`
            : `<button class="btn btn-secondary" type="button" data-user-penalty="mute" data-days="7" data-id="${esc(user.id)}">禁言 7 天</button>
               <button class="btn btn-secondary" type="button" data-user-penalty="mute" data-days="30" data-id="${esc(user.id)}">禁言 30 天</button>
               <button class="btn btn-danger" type="button" data-user-penalty="ban" data-id="${esc(user.id)}">封禁</button>`}
        </div>
      </div>
    `;
  }

  async function loadUsers(q = "") {
    try {
      const data = await api(`/admin/community/users?q=${encodeURIComponent(q)}`);
      $("user-list").innerHTML = data.users.length
        ? data.users.map(userRow).join("")
        : `<div class="empty">没有匹配的用户。</div>`;
    } catch (error) {
      $("user-list").innerHTML = `<div class="empty">${esc(error.message)}</div>`;
    }
  }

  async function loadAudit() {
    try {
      const data = await api("/admin/community/audit?limit=120");
      $("audit-list").innerHTML = data.entries.length
        ? `<table class="audit-table"><thead><tr><th>时间</th><th>操作者</th><th>动作</th><th>目标</th><th>备注</th></tr></thead><tbody>${data.entries.map((entry) => `<tr><td>${fmtTime(entry.created_at)}</td><td>${esc(entry.actor)}</td><td>${esc(entry.action)}</td><td>${esc(entry.target || "")}</td><td>${esc(entry.detail || "")}</td></tr>`).join("")}</tbody></table>`
        : `<div class="empty">还没有操作记录。</div>`;
    } catch (error) {
      $("audit-list").innerHTML = `<div class="empty">${esc(error.message)}</div>`;
    }
  }

  async function switchTab(tab) {
    state.tab = tab;
    document.querySelectorAll(".side-nav button").forEach((button) => button.classList.toggle("active", button.dataset.tab === tab));
    for (const name of ["overview", "queue", "reports", "merchants", "users", "appeals", "audit"]) {
      $(`tab-${name}`).classList.toggle("hidden", name !== tab);
    }
    if (tab === "overview") await loadOverview();
    if (tab === "queue") await loadQueue();
    if (tab === "reports") await loadReports();
    if (tab === "merchants") await loadMerchants();
    if (tab === "users") await loadUsers($("user-q")?.value.trim() || "");
    if (tab === "appeals") await loadAppeals();
    if (tab === "audit") await loadAudit();
  }

  async function reviewPost(id, action) {
    const defaults = {
      approve: "资料核实通过",
      changes: "请补充优惠有效期或使用条件",
      author_only: "待补充材料，先仅作者可见",
      remove: "违反社区公约",
    };
    const note = window.prompt("审核备注（会通知作者，可留空）", defaults[action] || "");
    if (note === null) return;
    try {
      await api(`/admin/community/posts/${encodeURIComponent(id)}/review`, {
        method: "POST",
        body: { action, reason: action, note },
      });
      toast(action === "approve" ? "已通过并发布" : "已处置，作者会收到通知", "ok");
      await loadQueue();
      await loadOverview();
      await loadAudit();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function resolveReport(id, action) {
    const note = window.prompt(action === "remove" ? "删除理由（会通知作者）" : "驳回说明（可留空）", action === "remove" ? "违反社区公约" : "");
    if (note === null) return;
    try {
      await api(`/admin/community/reports/${encodeURIComponent(id)}/resolve`, {
        method: "POST",
        body: { action, note },
      });
      toast(action === "remove" ? "内容已删除，作者可申诉" : "举报已驳回", "ok");
      await loadReports();
      await loadOverview();
      await loadAudit();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function setMerchantStatus(id, status) {
    if (!window.confirm(`把商家状态改为 ${status}？`)) return;
    try {
      await api(`/admin/community/merchants/${encodeURIComponent(id)}/status`, { method: "POST", body: { status } });
      toast("商家状态已更新", "ok");
      await loadMerchants();
      await loadOverview();
      await loadAudit();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function applyPenalty(id, action, days = null) {
    const label = action === "mute" ? `禁言 ${days || 7} 天` : ({ warn: "警告", ban: "封禁", unban: "解除限制" }[action] || action);
    const reason = window.prompt(`${label}的理由（会写审计）`, action === "warn" ? "提醒遵守社区公约" : "");
    if (reason === null) return;
    try {
      await api(`/admin/community/users/${encodeURIComponent(id)}/penalty`, {
        method: "POST",
        body: { action, days: action === "mute" ? (days || 7) : null, reason },
      });
      toast(`${label}已记录`, "ok");
      await loadUsers($("user-q")?.value.trim() || "");
      await loadAudit();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function resolveAppeal(id, outcome) {
    const note = window.prompt(outcome === "overturn" ? "撤销理由（会通知用户）" : "维持理由（可留空）", outcome === "overturn" ? "复核后恢复展示" : "维持原处理");
    if (note === null) return;
    try {
      await api(`/admin/community/appeals/${encodeURIComponent(id)}/resolve`, {
        method: "POST",
        body: { outcome, note },
      });
      toast(outcome === "overturn" ? "已撤销处理并恢复内容" : "已维持原处理", "ok");
      await loadAppeals();
      await loadQueue();
      await loadAudit();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function saveMerchant(event) {
    event.preventDefault();
    hideNotice($("merchant-notice"));
    try {
      await api("/admin/community/merchants", {
        method: "POST",
        body: {
          email: $("merchant-email").value.trim(),
          vendorId: $("merchant-vendor").value.trim(),
          name: $("merchant-name").value.trim() || undefined,
        },
      });
      $("merchant-email").value = "";
      $("merchant-vendor").value = "";
      $("merchant-name").value = "";
      toast("商家已认证", "ok");
      await loadMerchants();
      await loadOverview();
      await loadAudit();
    } catch (error) {
      notice($("merchant-notice"), error.message, "error");
      $("merchant-notice").classList.remove("hidden");
    }
  }

  $("login").addEventListener("click", login);
  $("passcode").addEventListener("keydown", (event) => {
    if (event.key === "Enter") login();
  });
  $("logout").addEventListener("click", async () => {
    try { await api("/admin/logout", { method: "POST" }); } catch {}
    state.token = "";
    try { localStorage.removeItem(TOKEN_KEY); } catch {}
    setLoggedIn(false);
  });

  document.querySelectorAll(".side-nav button").forEach((button) => {
    button.addEventListener("click", () => switchTab(button.dataset.tab));
  });
  document.querySelectorAll("[data-tab-jump]").forEach((button) => {
    button.addEventListener("click", () => switchTab(button.dataset.tabJump));
  });
  document.querySelectorAll("[data-queue-status]").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll("[data-queue-status]").forEach((item) => item.classList.toggle("active", item === button));
      state.queueStatus = button.dataset.queueStatus;
      loadQueue();
    });
  });
  document.querySelectorAll("[data-queue-type]").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll("[data-queue-type]").forEach((item) => item.classList.toggle("active", item === button));
      document.querySelectorAll("[data-queue-risk]").forEach((item) => item.classList.remove("active"));
      state.queueType = button.dataset.queueType;
      state.queueRisk = "";
      loadQueue();
    });
  });
  document.querySelectorAll("[data-queue-risk]").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll("[data-queue-risk]").forEach((item) => item.classList.toggle("active", item === button));
      document.querySelectorAll("[data-queue-type]").forEach((item) => item.classList.remove("active"));
      state.queueRisk = button.dataset.queueRisk;
      state.queueType = "";
      loadQueue();
    });
  });
  $("queue-search").addEventListener("submit", (event) => {
    event.preventDefault();
    state.queueQuery = $("queue-q").value.trim();
    loadQueue();
  });
  $("queue-search-clear").addEventListener("click", () => {
    $("queue-q").value = "";
    state.queueQuery = "";
    loadQueue();
  });
  document.querySelectorAll("[data-report-status]").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll("[data-report-status]").forEach((item) => item.classList.toggle("active", item === button));
      state.reportStatus = button.dataset.reportStatus;
      loadReports();
    });
  });

  $("queue-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-review]");
    if (button) reviewPost(button.dataset.id, button.dataset.review);
  });
  $("report-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-report-result]");
    if (button) resolveReport(button.dataset.id, button.dataset.reportResult);
  });
  $("merchant-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-merchant-status]");
    if (button) setMerchantStatus(button.dataset.id, button.dataset.merchantStatus);
  });
  $("appeal-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-appeal-result]");
    if (button) resolveAppeal(button.dataset.id, button.dataset.appealResult);
  });
  $("user-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-user-penalty]");
    if (button) applyPenalty(button.dataset.id, button.dataset.userPenalty, Number(button.dataset.days) || null);
  });
  $("merchant-form").addEventListener("submit", saveMerchant);
  $("user-search").addEventListener("submit", (event) => {
    event.preventDefault();
    loadUsers($("user-q").value.trim());
  });

  (async () => {
    if (!state.token) {
      setLoggedIn(false);
      return;
    }
    try {
      await api("/admin/me");
      await switchTab("overview");
      setLoggedIn(true);
      await loadQueue();
      await loadReports();
      await loadMerchants();
      await loadAppeals();
    } catch {
      setLoggedIn(false);
    }
  })();
})();

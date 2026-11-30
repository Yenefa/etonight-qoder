(() => {
  const API = location.hostname.endsWith(".qoder.website") || location.hostname.endsWith(".qoder.zone")
    ? "/functions/v1/app/api"
    : "/api";
  const TOKEN_KEY = "te-user-token";
  const CAMPUS_KEY = "te-campus";
  const appShell = document.getElementById("app-shell");
  const app = document.getElementById("app");
  const modalRoot = document.getElementById("modal-root");
  const toastEl = document.getElementById("toast");

  const TABS = [
    { id: "recommend", label: "推荐" },
    { id: "merchant", label: "商家动态" },
    { id: "user", label: "同学说" },
    { id: "following", label: "关注" },
  ];
  const STATUS_LABEL = {
    pending: "审核中",
    published: "已发布",
    needs_changes: "需修改",
    author_only: "仅自己可见",
    removed: "已移除",
    expired: "已过期",
    open: "待回应",
    responded: "已回应",
    adopted: "已采纳",
    declined: "暂不采纳",
    upheld: "维持原处理",
    overturned: "已撤销处理",
  };
  const REASONS = [
    ["food_safety", "食品安全"],
    ["privacy", "隐私泄露"],
    ["fraud", "欺诈/假优惠"],
    ["harassment", "人身攻击"],
    ["fake_offer", "虚假优惠"],
    ["spam", "广告/站外导流"],
    ["copyright", "盗图/侵权"],
    ["other", "其他"],
  ];
  const MERCHANT_TYPES = [
    ["merchant_offer", "优惠活动"],
    ["merchant_new", "新品上架"],
    ["merchant_story", "店铺日常"],
  ];
  const USER_TYPES = [
    ["user_review", "晒图"],
    ["user_ask", "求推荐"],
    ["user_suggestion", "给建议"],
  ];

  const state = {
    token: (() => { try { return localStorage.getItem(TOKEN_KEY) || ""; } catch { return ""; } })(),
    user: null,
    points: 0,
    merchant: null,
    campuses: [],
    campus: "",
    catalog: null,
    tab: "recommend",
    q: "",
    posts: [],
    feedError: "",
    feedStats: null,
    detailPostId: "",
    detailSort: "latest",
    showCampus: false,
    searchOpen: false,
    composerType: "user_review",
    photos: [],
    draft: null,
    my: null,
    reportTarget: null,
    restoreScroll: null,
  };

  const esc = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

  const ICONS = {
    home: '<path d="m3 10 9-7 9 7v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M9 22V12h6v10"/>',
    book: '<path d="M2 4h6a4 4 0 0 1 4 4v12a4 4 0 0 0-4-4H2Z"/><path d="M22 4h-6a4 4 0 0 0-4 4v12a4 4 0 0 1 4-4h6Z"/>',
    chat: '<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5 8.5 8.5 0 0 1-3.8-.9L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5Z"/><path d="M8 10h8M8 14h5"/>',
    heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
    chevron: '<path d="m6 9 6 6 6-6"/>',
    back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 10.6 6.8-4.2M8.6 13.4l6.8 4.2"/>',
    send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
    camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3Z"/><circle cx="12" cy="13" r="3"/>',
    check: '<path d="m20 6-11 11-5-5"/>',
    close: '<path d="M18 6 6 18M6 6l12 12"/>',
    flag: '<path d="M4 22V4h10l-1 3h7l-2 5 2 5h-7l-1-3H4"/>',
    alert: '<path d="m10.3 3.9-8.4 14.6A2 2 0 0 0 3.6 21h16.8a2 2 0 0 0 1.7-2.5L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>',
    arrow: '<path d="m3 11 19-9-9 19-2-8Z"/>',
    lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  };
  const ico = (name, size = 16) =>
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;

  function safeUrl(value) {
    const url = String(value || "");
    if (/^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/.test(url)) return url;
    if (/^https?:\/\//i.test(url)) return url;
    return "/food-fallback.svg";
  }

  function avatar(name) {
    const text = String(name || "同学").slice(0, 1);
    const code = [...String(name || "同学")].reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
    const tone = ["", "butter", "berry", "cocoa"][code % 4];
    return `<span class="post-avatar-text ${tone}" aria-hidden="true">${esc(text)}</span>`;
  }

  function fmtTime(ts) {
    if (!ts) return "";
    const date = new Date(Number(ts) * 1000);
    const now = new Date();
    const diff = (now.getTime() - date.getTime()) / 1000;
    if (diff >= 0 && diff < 60) return "刚刚";
    if (diff >= 0 && diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
    const pad = (n) => String(n).padStart(2, "0");
    if (date.toDateString() === now.toDateString()) return `今天 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function fmtWindow(from, until) {
    if (!from || !until) return "";
    const a = new Date(Number(from) * 1000);
    const b = new Date(Number(until) * 1000);
    const pad = (n) => String(n).padStart(2, "0");
    const sameDay = a.toDateString() === b.toDateString();
    if (sameDay) return `${pad(a.getMonth() + 1)}-${pad(a.getDate())} ${pad(a.getHours())}:${pad(a.getMinutes())}–${pad(b.getHours())}:${pad(b.getMinutes())}`;
    return `${pad(a.getMonth() + 1)}-${pad(a.getDate())} ${pad(a.getHours())}:${pad(a.getMinutes())} — ${pad(b.getMonth() + 1)}-${pad(b.getDate())} ${pad(b.getHours())}:${pad(b.getMinutes())}`;
  }

  function money(value) {
    return `¥${Number(value || 0)}`;
  }

  function currentCampus() {
    return state.campuses.find((item) => item.id === state.campus) || null;
  }

  function campusName() {
    return currentCampus()?.name || "当前学校";
  }

  function mediaClass(count) {
    if (count >= 3) return "three";
    if (count === 2) return "two";
    return "one";
  }

  function vendorLocation(vendor) {
    const label = String(vendor?.locationLabel || vendor?.region || "").trim();
    const note = String(vendor?.locationNote || "").trim();
    if (!label) return note || "位置见说明";
    if (!note) return label;
    const normalize = (value) => value.replace(/[\s，,。；;、（）()·-]/g, "");
    if (normalize(note) === normalize(label) || normalize(note).includes(normalize(label)) || normalize(label).includes(normalize(note))) {
      return label.length >= note.length ? label : note;
    }
    return `${label} · ${note}`;
  }

  function setToken(token) {
    state.token = token || "";
    try {
      if (state.token) localStorage.setItem(TOKEN_KEY, state.token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {}
    if (!state.token) {
      state.user = null;
      state.points = 0;
      state.merchant = null;
    }
  }

  async function api(path, { method = "GET", body, auth = true } = {}) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (auth && state.token) {
      headers.Authorization = `Bearer ${state.token}`;
      headers["x-community-token"] = state.token;
    }
    const response = await fetch(API + path, {
      method,
      headers,
      credentials: "same-origin",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401 && auth) setToken("");
      throw new Error(data.error || "操作失败，请稍后再试");
    }
    return data;
  }

  function toast(message, type = "") {
    toastEl.textContent = message;
    toastEl.className = `toast ${type}`;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => toastEl.classList.add("hidden"), 3200);
  }

  function renderApp(html, { nav = true, composer = false } = {}) {
    appShell.classList.toggle("no-nav", !nav);
    appShell.classList.toggle("composer-shell", composer);
    app.innerHTML = html;
    if (state.restoreScroll !== null) {
      const y = state.restoreScroll;
      state.restoreScroll = null;
      requestAnimationFrame(() => window.scrollTo(0, y));
    }
  }

  function rememberScroll() {
    state.restoreScroll = window.scrollY;
  }

  function loadingShell(message = "正在加载…") {
    return `
      ${topbar(false)}
      <div class="feed-status"><strong>${esc(message)}</strong><br />饭搭子社区正在准备今天的动态。</div>
      ${bottomNav()}
    `;
  }

  function pageError(message) {
    return `
      ${topbar(false)}
      <div class="feed-status"><strong>这条内容暂时打不开</strong><br />${esc(message)}<br /><a href="/community" style="color:var(--red-dark);font-weight:800">回社区看看</a></div>
      ${bottomNav()}
    `;
  }

  function topbar(showSearch = true) {
    const user = state.user;
    return `
      <header class="topbar">
        <button class="campus-button" type="button" data-action="campus-toggle" aria-expanded="${state.showCampus ? "true" : "false"}">
          ${ico("pin", 15)}
          <span>${esc(campusName())}</span>
          ${ico("chevron", 11).replace('class="', 'class="chevron ')}
        </button>
        <div class="top-actions">
          ${showSearch ? `<button class="icon-btn" type="button" data-action="search-toggle" aria-label="搜索">${ico("search", 16)}</button>` : ""}
          ${user
            ? `<a class="avatar-btn" href="/community/me" aria-label="我的社区">${esc(user.nickname.slice(0, 1))}</a>`
            : `<button class="login-pill" type="button" data-action="login">登录</button>`}
        </div>
      </header>
      ${state.showCampus ? campusMenu() : ""}
    `;
  }

  function campusMenu() {
    return `
      <div class="campus-menu" role="menu" aria-label="选择学校">
        ${state.campuses.map((campus) => `
          <button type="button" data-action="campus" data-id="${esc(campus.id)}" class="${campus.id === state.campus ? "active" : ""}">
            <span>${esc(campus.name)}</span>
            ${campus.id === state.campus ? ico("check", 13) : ""}
          </button>
        `).join("")}
      </div>
    `;
  }

  function bottomNav() {
    return `
      <nav class="bottom-nav" aria-label="主导航">
        <a href="/">${ico("home", 20)}<span>一起吃</span></a>
        <a href="/?tab=catalog">${ico("book", 20)}<span>美食图鉴</span></a>
        <a href="/community" class="active" aria-current="page">${ico("chat", 20)}<span>饭搭子</span></a>
        <a href="/?tab=favorites">${ico("heart", 20)}<span>我的收藏</span></a>
      </nav>
    `;
  }

  function tabs() {
    return `
      <nav class="feed-tabs" aria-label="社区分类">
        ${TABS.map((tab) => `<button type="button" class="${state.tab === tab.id ? "active" : ""}" data-action="tab" data-tab="${tab.id}">${tab.label}</button>`).join("")}
      </nav>
    `;
  }

  function searchRow() {
    return `
      <form class="search-row" data-search-form>
        <input id="feed-search" type="search" value="${esc(state.q)}" placeholder="搜商家、菜品、同学…" aria-label="搜索社区" />
        <button type="submit">搜索</button>
        <button type="button" data-action="search-clear">清除</button>
      </form>
    `;
  }

  function postCard(post) {
    const isMerchant = post.type.startsWith("merchant_");
    const name = isMerchant ? (post.merchant?.name || post.vendor?.name || "认证商家") : post.author.nickname;
    const media = post.media || [];
    const image = isMerchant
      ? `<img class="post-avatar" src="${esc(safeUrl(post.vendor?.image))}" alt="" />`
      : avatar(name);
    const typeClass = post.type;
    const meta = isMerchant
      ? `认证商家 <i></i> ${esc(campusName())}${post.vendor?.locationLabel ? ` <i></i> ${esc(post.vendor.locationLabel)}` : ""}`
      : `${esc(post.campusName)} <i></i> ${fmtTime(post.publishedAt || post.createdAt)}`;
    return `
      <article class="post-card ${isMerchant ? "" : "user"} ${post.type === "user_suggestion" ? "suggestion" : ""}" data-href="/community/post/${esc(post.id)}">
        <header class="post-head">
          ${image}
          <div class="post-who">
            <div class="post-name">
              ${esc(name)}
              ${isMerchant ? `<span class="seal">${ico("check", 9)}</span>` : ""}
            </div>
            <div class="post-meta">${meta}</div>
          </div>
          <span class="type-pill ${typeClass}">${esc(post.typeLabel)}</span>
        </header>
        <h2 class="post-title">${esc(post.title)}</h2>
        ${post.body ? `<p class="post-body">${esc(post.body)}</p>` : ""}
        ${media.length ? `<div class="post-media ${mediaClass(media.length)}">${media.slice(0, 3).map((item) => `<img src="${esc(safeUrl(item.url))}" alt="" loading="lazy" />`).join("")}</div>` : ""}
        ${post.offer ? offerHtml(post.offer, post.status) : ""}
        ${isMerchant && post.vendor ? vendorLine(post.vendor) : ""}
        ${post.suggestionStatus ? `<span class="adopted">${ico("check", 10)} ${esc(STATUS_LABEL[post.suggestionStatus] || post.suggestionStatus)}</span>` : ""}
        ${post.merchantReply ? `<div class="reply-preview"><b>商家回复</b>${esc(post.merchantReply)}</div>` : ""}
        <footer class="post-foot">
          ${isMerchant
            ? `<button class="action ${post.viewer?.wanted ? "strong" : ""}" type="button" data-action="want" data-id="${esc(post.id)}">${ico("heart", 14)} 想吃 ${post.wantCount}</button>`
            : `<button class="action ${post.viewer?.helpful ? "strong" : ""}" type="button" data-action="helpful" data-id="${esc(post.id)}">${ico("check", 14)} 有用 ${post.helpfulCount}</button>`}
          <span class="action">${ico("chat", 14)} 评论 ${post.commentCount}</span>
          <span class="spacer"></span>
          <span class="audited">${isMerchant ? "商家发布 · 已审核" : "个人体验"}</span>
        </footer>
      </article>
    `;
  }

  function offerHtml(offer, status, structured = false) {
    const original = offer.originalPrice ? `<small>原价 ${money(offer.originalPrice)}</small>` : "";
    const showQuota = offer.quotaPerDay && !String(offer.usage || "").includes("限");
    if (structured) {
      return `
        <div class="offer-strip offer-structured">
          <div class="offer-top">
            <span class="offer-price">${money(offer.price)} / 份 ${original}</span>
            ${status === "published" ? `<span class="offer-stamp">平台已审核</span>` : ""}
          </div>
          <div class="offer-deal">${esc(offer.dealTitle)}</div>
          <div class="offer-detail-rows">
            <div><span>时间</span><b>${fmtWindow(offer.validFrom, offer.validUntil)}</b></div>
            <div><span>限量</span><b>${offer.quotaPerDay ? `每天限 ${offer.quotaPerDay} 份` : "以商家说明为准"}</b></div>
            <div><span>用法</span><b>${esc(offer.usage)}</b></div>
          </div>
        </div>
      `;
    }
    return `
      <div class="offer-strip">
        <div class="offer-top">
          <span class="offer-price">${money(offer.price)} / 份 ${original}</span>
          <span class="offer-time">${fmtWindow(offer.validFrom, offer.validUntil)}</span>
        </div>
        <div class="offer-rows">
          <span>${esc(offer.dealTitle)}</span>
          ${showQuota ? `<span>每天限 ${offer.quotaPerDay} 份</span>` : ""}
          <span>${esc(offer.usage)}</span>
        </div>
        ${status === "published" ? `<span class="offer-stamp">平台已审核</span>` : ""}
      </div>
    `;
  }

  function vendorLine(vendor) {
    return `<div class="vendor-line">${ico("pin", 12)}<strong>${esc(vendor.name)}</strong> · ${esc(vendorLocation(vendor))}</div>`;
  }

  function feedEmpty() {
    const copy = {
      recommend: ["还没有动态", "先去逛逛美食图鉴，或者把第一家摊主拉进来。"],
      merchant: ["商家动态还空着", "认证商家发优惠、新品或出摊通知后会出现在这里。"],
      user: ["同学说还空着", "吃完来晒一张图，或者问一句“附近还有什么”。"],
      following: ["还没有关注", "在帖子详情里关注商家或同学，这里就会留下他们的更新。"],
    }[state.tab] || ["还没有动态", "晚点再来看看。"];
    return `<div class="feed-status"><strong>${copy[0]}</strong><br />${copy[1]}</div>`;
  }

  async function renderFeed(showLoading = true) {
    document.title = "饭搭子社区 · 今晚吃什么";
    if (showLoading) renderApp(loadingShell(), { nav: true });
    try {
      const params = new URLSearchParams({ campus: state.campus || "", tab: state.tab });
      if (state.q) params.set("q", state.q);
      const data = await api(`/community/feed?${params.toString()}`, { auth: Boolean(state.token) });
      state.posts = data.posts || [];
      state.feedStats = data.stats || null;
      state.feedError = "";
    } catch (error) {
      state.posts = [];
      state.feedStats = null;
      state.feedError = error.message;
    }
    const stats = state.feedStats || {};
    const statsNote = (stats.suggestionsAdopted || stats.newVendors)
      ? `<b>本周 ${stats.suggestionsAdopted || 0} 条建议被采纳</b> · ${stats.newVendors || 0} 家新摊入驻`
      : `<b>真店真人</b> · 说清优惠 · 友善吐槽`;
    const content = `
      ${topbar(true)}
      <div class="community-head">
        <div>
          <h1>饭搭子</h1>
          <p>吃过的同学，替你探过路</p>
        </div>
        <button class="post-btn" type="button" data-action="compose">${ico("plus", 14)} 发帖</button>
      </div>
      ${tabs()}
      <div class="community-note">
        <span>${statsNote}</span>
        <a href="/community/rules">社区公约 →</a>
      </div>
      ${state.searchOpen ? searchRow() : ""}
      <section class="feed" aria-label="社区信息流">
        ${state.feedError ? `<div class="feed-status"><strong>没有连上社区</strong><br />${esc(state.feedError)}</div>` : state.posts.length ? state.posts.map(postCard).join("") : feedEmpty()}
      </section>
      ${bottomNav()}
    `;
    renderApp(content, { nav: true });
    if (state.searchOpen) {
      const input = document.getElementById("feed-search");
      if (input && !state.q) setTimeout(() => input.focus(), 50);
    }
  }

  function commentStatus(comment) {
    if (comment.kind !== "suggestion") return "";
    return `<div class="suggestion-line">
      <span class="status-pill ${comment.suggestionStatus || "open"}">${esc(STATUS_LABEL[comment.suggestionStatus] || "待回应")}</span>
      ${comment.canSetSuggestion ? ["responded", "adopted", "declined"].map((status) => `<button type="button" data-action="status-comment" data-id="${esc(comment.id)}" data-status="${status}" class="${comment.suggestionStatus === status ? "active" : ""}">${esc(STATUS_LABEL[status])}</button>`).join("") : ""}
    </div>`;
  }

  function commentHtml(comment) {
    return `
      <div class="comment">
        ${avatar(comment.author.nickname)}
        <div class="main">
          <div class="name">${esc(comment.author.nickname)} <span>· ${fmtTime(comment.createdAt)}</span></div>
          <p class="text">${esc(comment.body)}</p>
          ${(comment.media || []).length ? `<div class="comment-media">${comment.media.map((item) => `<img src="${esc(safeUrl(item.url))}" alt="" loading="lazy" />`).join("")}</div>` : ""}
          ${comment.kind === "suggestion" ? commentStatus(comment) : ""}
          ${comment.merchantReply ? `<div class="mini-reply"><b>商家回复：</b>${esc(comment.merchantReply)}</div>` : ""}
          <div class="foot">
            <button type="button" data-action="helpful-comment" data-id="${esc(comment.id)}">${ico("check", 11)} 有用 ${comment.helpfulCount}</button>
            ${comment.canReply ? `<button type="button" data-action="reply-comment" data-id="${esc(comment.id)}">商家回复</button>` : ""}
            ${!comment.isAuthor ? `<button type="button" data-action="report" data-target-type="comment" data-target-id="${esc(comment.id)}">举报</button>` : ""}
          </div>
        </div>
      </div>
    `;
  }

  function detailStatus(post) {
    if (post.status === "pending") return `<div class="notice-box">审核中：通过后会出现在信息流。${post.reviewNote ? ` 备注：${esc(post.reviewNote)}` : ""}</div>`;
    if (post.status === "needs_changes") return `<div class="notice-box error">需要修改：${esc(post.reviewNote || "请补充或调整内容后重新提交。")}</div>`;
    if (post.status === "author_only") return `<div class="notice-box error">这条内容目前仅自己可见：${esc(post.reviewNote || "管理员正在核实。")}</div>`;
    if (post.status === "removed") return `<div class="notice-box error">这条内容已被移除：${esc(post.reviewNote || "如属误判，可在「我的社区」申诉。")}</div>`;
    if (post.status === "expired") return `<div class="notice-box">这条优惠已过期。可以看看其他商家动态。</div>`;
    return "";
  }

  function mapUrl(vendor) {
    const c = vendor?.coordinates;
    if (!c || c.latitude == null || c.longitude == null) return null;
    if (String(c.system || "").toUpperCase() !== "GCJ02") return null;
    return `https://uri.amap.com/marker?position=${encodeURIComponent(c.longitude)},${encodeURIComponent(c.latitude)}&name=${encodeURIComponent(vendor.name || "店铺")}`;
  }

  async function renderDetail(postId, sort = state.detailSort || "latest") {
    document.title = "帖子详情 · 饭搭子社区";
    state.detailPostId = postId;
    state.detailSort = ["latest", "helpful", "images"].includes(sort) ? sort : "latest";
    renderApp(loadingShell("正在打开帖子…"), { nav: false });
    let post;
    try {
      const data = await api(`/community/posts/${encodeURIComponent(postId)}?commentSort=${encodeURIComponent(state.detailSort)}`, { auth: Boolean(state.token) });
      post = data.post;
    } catch (error) {
      renderApp(pageError(error.message), { nav: true });
      return;
    }
    const isMerchant = post.type.startsWith("merchant_");
    const name = isMerchant ? (post.merchant?.name || post.vendor?.name || "认证商家") : post.author.nickname;
    const image = isMerchant
      ? `<img class="post-avatar" src="${esc(safeUrl(post.vendor?.image))}" alt="" />`
      : avatar(name);
    const media = post.media || [];
    const followType = post.merchant ? "merchant" : "user";
    const followId = post.merchant?.id || post.author.id;
    const canFollow = state.user && !post.viewer.isAuthor;
    const merchantReplyButton = post.type === "user_suggestion" && post.viewer.canReply
      ? `<button class="btn btn-secondary" type="button" data-action="reply-post" data-id="${esc(post.id)}">${ico("chat", 14)} 商家回复</button>`
      : "";
    const suggestionSetter = post.type === "user_suggestion" && post.viewer.canSetSuggestion
      ? `<div class="suggestion-line">${["responded", "adopted", "declined"].map((status) => `<button type="button" data-action="status-post" data-id="${esc(post.id)}" data-status="${status}" class="${post.suggestionStatus === status ? "active" : ""}">${esc(STATUS_LABEL[status])}</button>`).join("")}</div>`
      : "";
    const map = mapUrl(post.vendor);
    const content = `
      <div class="detail-top">
        <a class="icon-btn" href="/community" aria-label="返回社区">${ico("back", 17)}</a>
        <span class="title">帖子详情</span>
        ${state.user && !post.viewer.isAuthor
          ? `<button class="icon-btn" type="button" data-action="report" data-target-type="post" data-target-id="${esc(post.id)}" aria-label="举报">${ico("flag", 16)}</button>`
          : `<span style="width:34px"></span>`}
      </div>
      <div class="detail-wrap">
        ${detailStatus(post)}
        <div class="detail-author">
          ${image}
          <div>
            <div class="name">${esc(name)} ${isMerchant ? `<span class="seal">${ico("check", 9)}</span>` : ""}</div>
            <div class="meta">${isMerchant ? `认证商家 · ${esc(post.campusName)}${post.vendor?.locationLabel ? ` · ${esc(post.vendor.locationLabel)}` : ""}` : `${esc(post.campusName)} · ${fmtTime(post.publishedAt || post.createdAt)}`}</div>
          </div>
          ${canFollow ? `<button class="follow-btn ${post.viewer.following ? "following" : ""}" type="button" data-action="follow" data-type="${followType}" data-id="${esc(followId)}">${post.viewer.following ? "已关注" : "关注"}</button>` : ""}
        </div>
        <div class="detail-type">
          <span class="type-pill ${post.type}">${esc(post.typeLabel)}</span>
          ${post.status !== "published" ? statusPill(post.status) : ""}
        </div>
        <h1 class="detail-title">${esc(post.title)}</h1>
        <p class="detail-body">${esc(post.body)}</p>
        ${media.length ? `<div class="detail-media ${mediaClass(media.length)}">${media.slice(0, 3).map((item) => `<img src="${esc(safeUrl(item.url))}" alt="" loading="lazy" />`).join("")}</div>` : ""}
        ${post.offer ? offerHtml(post.offer, post.status, true) : ""}
        <div class="action-row">
          ${isMerchant
            ? `<button class="btn btn-primary" type="button" data-action="want" data-id="${esc(post.id)}">${ico("heart", 15)} ${post.viewer.wanted ? "已想吃" : "想吃"} · ${post.wantCount}</button>`
            : `<button class="btn btn-primary" type="button" data-action="helpful" data-id="${esc(post.id)}">${ico("check", 15)} ${post.viewer.helpful ? "已有用" : "有用"} · ${post.helpfulCount}</button>`}
          <button class="btn btn-secondary" type="button" data-action="share" data-id="${esc(post.id)}">${ico("share", 15)} 分享</button>
          ${merchantReplyButton}
        </div>
        ${post.vendor ? `
          <div class="vendor-card">
            <img src="${esc(safeUrl(post.vendor.image))}" alt="" />
            <div class="who">
              <strong>${esc(post.vendor.name)}</strong>
              <span>${esc(vendorLocation(post.vendor))}</span>
            </div>
            ${map ? `<a class="go" href="${esc(map)}" target="_blank" rel="noreferrer">${ico("arrow", 13)} 导航</a>` : `<span class="status-pill">位置以现场为准</span>`}
          </div>
        ` : ""}
        ${post.merchantReply ? `<div class="merchant-reply"><img class="post-avatar" src="${esc(safeUrl(post.vendor?.image))}" alt="" /><div class="txt"><b>商家回复</b>${esc(post.merchantReply)}</div></div>` : ""}
        ${post.suggestionStatus ? `<div class="suggestion-line"><span class="status-pill ${post.suggestionStatus}">建议${esc(STATUS_LABEL[post.suggestionStatus] || post.suggestionStatus)}</span>${suggestionSetter}${merchantReplyButton ? "" : ""}</div>` : ""}
        <div class="comments-head">
          <strong>同学反馈 ${post.commentCount}</strong>
          <div class="chips comment-sort">
            ${[["latest", "最新"], ["helpful", "最有帮助"], ["images", "带图"]].map(([key, label]) => `<button type="button" data-action="comment-sort" data-sort="${key}" class="${state.detailSort === key ? "active" : ""}">${label}</button>`).join("")}
          </div>
        </div>
        ${post.comments.length ? post.comments.map(commentHtml).join("") : `<div class="empty">还没有评论。你可以说点真实的，或者给商家提个建议。</div>`}
        <div class="community-footnote">${post.offer || post.type.startsWith("merchant_") ? "优惠由商家提供，平台已核验发布者身份与价格字段。若现场价格不符，点右上角举报“虚假优惠”，我们会优先处理。" : "这是同学的个人体验，不代表平台结论；商家回复不等于平台背书。"}</div>
      </div>
      ${state.user ? `
        <form class="comment-bar" id="comment-form" data-post-id="${esc(post.id)}">
          <input class="input" id="comment-input" maxlength="300" placeholder="说点真实的…" aria-label="评论内容" />
          <select id="comment-kind" aria-label="评论类型" style="height:36px;border:1px solid #eadbc8;border-radius:999px;background:#fffaf2;font-size:9px;padding:0 6px;color:#7a6a60">
            <option value="comment">评论</option>
            <option value="suggestion">提建议</option>
          </select>
          <label class="round" for="comment-photos" aria-label="添加图片" title="添加图片">${ico("camera", 16)}</label>
          <input id="comment-photos" type="file" accept="image/jpeg,image/png,image/webp" multiple hidden />
          <button class="round send" type="submit" aria-label="发送评论">${ico("send", 16)}</button>
        </form>
      ` : `
        <div class="comment-bar">
          <button class="input" type="button" data-action="login" style="text-align:left">登录后评论、提建议</button>
          <button class="round" type="button" data-action="login" aria-label="登录">${ico("lock", 16)}</button>
        </div>
      `}
    `;
    renderApp(content, { nav: false });
  }

  function defaultDraft() {
    const now = new Date();
    const end = new Date(now);
    end.setHours(23, 0, 0, 0);
    if (end <= now) end.setDate(end.getDate() + 1);
    const local = (date) => {
      const pad = (n) => String(n).padStart(2, "0");
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
    };
    return {
      title: "",
      body: "",
      vendorId: "",
      dealTitle: "",
      price: "",
      originalPrice: "",
      validFrom: local(now),
      validUntil: local(end),
      quotaPerDay: "",
      usage: "到店出示本帖；不与其他优惠同享。",
      useVendorImage: true,
      authorize: false,
      rules: false,
    };
  }

  function ensureDraft() {
    if (!state.draft) state.draft = defaultDraft();
    return state.draft;
  }

  function findVendor(vendorId) {
    return (state.catalog || []).find((item) => item.id === vendorId) || null;
  }

  function campusVendors() {
    const campus = currentCampus();
    const ids = new Set(campus?.catalogIds || []);
    return (state.catalog || []).filter((item) => !ids.size || ids.has(item.id));
  }

  async function ensureCatalog() {
    if (state.catalog) return;
    try {
      const data = await api("/restaurants", { auth: false });
      state.catalog = data.restaurants || [];
    } catch {
      state.catalog = [];
    }
  }

  function captureDraft() {
    const draft = ensureDraft();
    const get = (id) => document.getElementById(id);
    const value = (id) => get(id)?.value ?? "";
    if (get("post-title")) draft.title = value("post-title");
    if (get("post-body")) draft.body = value("post-body");
    if (get("post-vendor")) draft.vendorId = value("post-vendor");
    if (get("offer-deal")) draft.dealTitle = value("offer-deal");
    if (get("offer-price")) draft.price = value("offer-price");
    if (get("offer-original")) draft.originalPrice = value("offer-original");
    if (get("offer-from")) draft.validFrom = value("offer-from");
    if (get("offer-until")) draft.validUntil = value("offer-until");
    if (get("offer-quota")) draft.quotaPerDay = value("offer-quota");
    if (get("offer-usage")) draft.usage = value("offer-usage");
    if (get("use-vendor-image")) draft.useVendorImage = get("use-vendor-image").checked;
    if (get("authorize")) draft.authorize = get("authorize").checked;
    if (get("rules")) draft.rules = get("rules").checked;
  }

  function typeAllowed(type) {
    if (MERCHANT_TYPES.some(([value]) => value === type)) return Boolean(state.merchant);
    return USER_TYPES.some(([value]) => value === type);
  }

  function selectedType() {
    if (!state.composerType || !typeAllowed(state.composerType)) {
      state.composerType = state.merchant ? "merchant_offer" : "user_review";
    }
    return state.composerType;
  }

  function photoPreview() {
    return `
      <div class="upload-box">
        ${state.photos.map((photo, index) => `
          <div class="thumb">
            <img src="${esc(safeUrl(photo.url))}" alt="" />
            <button type="button" data-action="remove-photo" data-index="${index}" aria-label="移除图片">${ico("close", 11)}</button>
          </div>
        `).join("")}
        ${state.photos.length < 9 ? `<label class="upload" for="photo-input">${ico("camera", 18)}<span>${state.photos.length ? "继续添加" : "上传图片"}</span></label>` : ""}
      </div>
      <input id="photo-input" type="file" accept="image/jpeg,image/png,image/webp" multiple hidden />
    `;
  }

  function merchantIdentity() {
    if (!state.merchant) return "";
    const vendor = findVendor(state.merchant.vendor_id) || {};
    return `
      <div class="identity-card">
        <img src="${esc(safeUrl(vendor.image))}" alt="" />
        <div class="who">
          <strong>${esc(state.merchant.name)} ${ico("check", 12)}</strong>
          <span>${esc(vendor.locationLabel || vendor.region || "已认证商家")} · 以商家身份发布</span>
        </div>
        <span class="role">认证商家</span>
      </div>
    `;
  }

  function vendorSelect() {
    const vendors = campusVendors();
    const selected = ensureDraft().vendorId;
    return `
      <div class="form-section">
        <label for="post-vendor"><span>关联店铺（可选）</span></label>
        <select class="select" id="post-vendor">
          <option value="">不关联店铺</option>
          ${vendors.map((vendor) => `<option value="${esc(vendor.id)}" ${selected === vendor.id ? "selected" : ""}>${esc(vendor.name)}${vendor.region ? ` · ${esc(vendor.region)}` : ""}</option>`).join("")}
        </select>
      </div>
    `;
  }

  function offerForm() {
    const draft = ensureDraft();
    return `
      <div class="offer-form">
        <div class="form-title"><b>把优惠写清楚</b><span>发布后不可改价</span></div>
        <div class="form-grid">
          <div class="full">
            <span class="mini-label">优惠内容</span>
            <input id="offer-deal" class="mini-input" maxlength="20" value="${esc(draft.dealTitle)}" placeholder="例如：第二份半价" />
          </div>
          <div>
            <span class="mini-label">现价（元）</span>
            <input id="offer-price" class="mini-input" type="number" min="0" max="999" value="${esc(draft.price)}" placeholder="10" />
          </div>
          <div>
            <span class="mini-label">原价（元，可空）</span>
            <input id="offer-original" class="mini-input" type="number" min="0" max="999" value="${esc(draft.originalPrice)}" placeholder="15" />
          </div>
          <div>
            <span class="mini-label">开始时间</span>
            <input id="offer-from" class="mini-input" type="datetime-local" value="${esc(draft.validFrom)}" />
          </div>
          <div>
            <span class="mini-label">结束时间</span>
            <input id="offer-until" class="mini-input" type="datetime-local" value="${esc(draft.validUntil)}" />
          </div>
          <div>
            <span class="mini-label">每天限量（可空）</span>
            <input id="offer-quota" class="mini-input" type="number" min="1" max="500" value="${esc(draft.quotaPerDay)}" placeholder="30" />
          </div>
          <div class="full">
            <span class="mini-label">使用说明</span>
            <input id="offer-usage" class="mini-input" maxlength="200" value="${esc(draft.usage)}" placeholder="到店出示本帖；不与其他优惠同享。" />
          </div>
        </div>
      </div>
    `;
  }

  function kindSelector() {
    const group = (label, types) => `
      <div class="form-section">
        <div class="label"><span>${label}</span></div>
        <div class="kind-grid">
          ${types.map(([value, text]) => `<button type="button" data-action="kind" data-kind="${value}" class="${selectedType() === value ? "active" : ""}">${text}</button>`).join("")}
        </div>
      </div>
    `;
    return state.merchant
      ? group("商家身份", MERCHANT_TYPES) + group("个人身份", USER_TYPES)
      : group("发布类型", USER_TYPES);
  }

  async function renderComposer() {
    document.title = "发布 · 饭搭子社区";
    if (!state.user) {
      renderApp(`
        ${topbar(false)}
        <div class="page-wrap">
          <div class="login-required">
            <h2>先登录，再开口</h2>
            <p>用邮箱验证码登录。同学可以晒图、求推荐、提建议；认证商家可以发优惠、新品和出摊通知。</p>
            <button class="btn btn-primary" type="button" data-action="login">邮箱验证码登录</button>
          </div>
        </div>
        ${bottomNav()}
      `, { nav: true });
      return;
    }
    await ensureCatalog();
    const draft = ensureDraft();
    const type = selectedType();
    const isMerchantType = type.startsWith("merchant_");
    const content = `
      <div class="composer-top">
        <a class="icon-btn" href="/community" aria-label="关闭">${ico("close", 17)}</a>
        <span class="title">发布动态</span>
        <button class="preview-btn" type="button" data-action="preview-post">预览</button>
      </div>
      <div class="composer-wrap">
        ${state.merchant && isMerchantType ? merchantIdentity() : ""}
        <form id="composer-form">
          ${kindSelector()}
          <div class="form-section">
            <label for="post-title"><span>标题</span><em>${draft.title.length} / 60</em></label>
            <input id="post-title" class="input" maxlength="60" value="${esc(draft.title)}" placeholder="一句话说清楚这条动态" />
          </div>
          <div class="form-section">
            <label for="post-body"><span>说清楚</span><em>${draft.body.length} / 500</em></label>
            <textarea id="post-body" class="textarea" maxlength="500" placeholder="优惠写清价格、时间、条件；体验写具体一点。">${esc(draft.body)}</textarea>
          </div>
          <div class="form-section">
            <div class="label"><span>图片（最多 9 张）</span><em>${state.photos.length} 张</em></div>
            ${photoPreview()}
            ${isMerchantType && (type === "merchant_offer" || type === "merchant_new") ? `<label class="checkbox-line"><input id="use-vendor-image" type="checkbox" ${draft.useVendorImage ? "checked" : ""} />没有上传图片时，使用店铺封面。</label>` : ""}
          </div>
          ${isMerchantType ? "" : vendorSelect()}
          ${type === "merchant_offer" ? offerForm() : ""}
          <label class="checkbox-line"><input id="authorize" type="checkbox" ${draft.authorize ? "checked" : ""} />我确认图片为本人拍摄或已取得授权，并允许本项目在校园试点中展示。</label>
          <label class="checkbox-line"><input id="rules" type="checkbox" ${draft.rules ? "checked" : ""} />我已阅读<a href="/community/rules" style="color:var(--red-dark)">社区公约</a>，知道优惠变更需新建帖子并说明。</label>
          <div class="composer-submit">
            <button type="submit">${isMerchantType ? "提交审核" : "发布"}</button>
            <p>${isMerchantType ? "认证商家首 3 条内容先审后发；通过后会进入信息流。" : "发布后会进入信息流；如触发风险词，会转人工审核。"}</p>
          </div>
        </form>
      </div>
    `;
    renderApp(content, { nav: false, composer: true });
  }

  function statusPill(status) {
    return `<span class="status-pill ${status}">${esc(STATUS_LABEL[status] || status)}</span>`;
  }

  function myPost(post) {
    return `
      <article class="my-post">
        <div class="top">
          <strong>${esc(post.title)}</strong>
          ${statusPill(post.status)}
        </div>
        <p>${esc(post.body)}</p>
        <div class="foot">
          <span>${esc(post.typeLabel)} · ${fmtTime(post.createdAt)}</span>
          <span>想吃 ${post.wantCount} · 评论 ${post.commentCount}</span>
          ${post.appealableActionId ? `<button type="button" data-action="appeal" data-action-id="${post.appealableActionId}">申诉</button>` : ""}
          ${post.appealStatus ? `<span>申诉：${esc(STATUS_LABEL[post.appealStatus] || post.appealStatus)}</span>` : ""}
          <a href="/community/post/${esc(post.id)}" style="margin-left:auto;color:var(--red-dark);font-weight:800">查看</a>
        </div>
      </article>
    `;
  }

  async function renderMe() {
    document.title = "我的社区 · 饭搭子";
    if (!state.user) {
      renderApp(`
        ${topbar(false)}
        <div class="page-wrap">
          <div class="login-required">
            <h2>登录后看你的社区</h2>
            <p>查看帖子审核进度、收藏、申诉和商家身份。</p>
            <button class="btn btn-primary" type="button" data-action="login">邮箱验证码登录</button>
          </div>
        </div>
        ${bottomNav()}
      `, { nav: true });
      return;
    }
    renderApp(loadingShell("正在打开我的社区…"), { nav: true });
    try {
      state.my = await api("/community/me");
    } catch (error) {
      renderApp(pageError(error.message), { nav: true });
      return;
    }
    const my = state.my;
    const content = `
      ${topbar(false)}
      <div class="page-wrap">
        <h1 class="page-title">我的社区</h1>
        <p class="page-sub">${esc(state.user.nickname)} · ${esc(state.user.email)} · ${state.points} 贡献积分</p>
        ${my.merchant ? `<div class="identity-card" style="margin-top:14px"><img src="${esc(safeUrl(findVendor(my.merchant.vendor_id)?.image))}" alt="" /><div class="who"><strong>${esc(my.merchant.name)} ${ico("check", 12)}</strong><span>认证商家 · 可以发优惠、新品和出摊通知</span></div><span class="role">商家</span></div>` : ""}
        <section class="my-section">
          <div class="section-title"><h2>我的帖子</h2><span>${my.posts.length} 条</span></div>
          ${my.posts.length ? my.posts.map(myPost).join("") : `<div class="empty">还没有发过帖子。<br /><a href="/community/new" style="color:var(--red-dark);font-weight:800">去发第一条</a></div>`}
        </section>
        <section class="my-section">
          <div class="section-title"><h2>我的收藏</h2><span>${my.favorites.length} 条</span></div>
          ${my.favorites.length ? my.favorites.map((post) => `<a class="my-post" href="/community/post/${esc(post.id)}"><div class="top"><strong>${esc(post.title)}</strong><span class="status-pill">${esc(post.typeLabel)}</span></div><p>${esc(post.body)}</p></a>`).join("") : `<div class="empty">还没有收藏。看到想吃的，点一下“想吃”。</div>`}
        </section>
        <section class="my-section">
          <div class="section-title"><h2>我的申诉</h2><span>${my.appeals.length} 条</span></div>
          ${my.appeals.length ? my.appeals.map((appeal) => `<div class="my-post"><div class="top"><strong>申诉 · ${esc(appeal.action)}</strong><span class="status-pill pending">${esc(STATUS_LABEL[appeal.status] || appeal.status)}</span></div><p>${esc(appeal.reason)}</p><div class="foot"><span>${fmtTime(appeal.created_at)}</span>${appeal.outcome_note ? `<span>结果：${esc(appeal.outcome_note)}</span>` : ""}</div></div>`).join("") : `<div class="empty">没有被处理的记录，也没有申诉。</div>`}
        </section>
        <button class="btn btn-ghost" type="button" data-action="logout" style="width:100%;margin-top:16px">退出登录</button>
      </div>
      ${bottomNav()}
    `;
    renderApp(content, { nav: true });
  }

  async function renderRules() {
    document.title = "社区公约 · 饭搭子";
    renderApp(loadingShell("正在打开社区公约…"), { nav: true });
    try {
      const data = await api("/community/rules", { auth: false });
      const content = `
        ${topbar(false)}
        <div class="page-wrap">
          <h1 class="page-title">社区公约</h1>
          <p class="page-sub">真店真人、说清优惠、友善吐槽。处理可申诉，举报人不会被公开。</p>
          <div class="rules-list">
            ${data.rules.map((rule, index) => `<div class="rule-card"><span class="num">${String(index + 1).padStart(2, "0")}</span><p>${esc(rule)}</p></div>`).join("")}
          </div>
          <p class="meta-line">版本 ${esc(data.version)} · 更新于 ${esc(data.updatedAt)} · 食品安全请走举报中的“食品安全”私密通道。</p>
        </div>
        ${bottomNav()}
      `;
      renderApp(content, { nav: true });
    } catch (error) {
      renderApp(pageError(error.message), { nav: true });
    }
  }

  async function doLoginRequest() {
    const email = document.getElementById("login-email")?.value.trim() || "";
    const notice = document.getElementById("login-notice");
    try {
      const data = await api("/auth/request-code", { method: "POST", body: { email }, auth: false });
      if (data.devCode) {
        const code = document.getElementById("login-code");
        if (code) code.value = data.devCode;
        notice.textContent = `开发模式验证码：${data.devCode}（已自动填入）`;
        notice.className = "notice-box ok";
      } else {
        notice.textContent = "验证码已发送，请查看邮箱（5 分钟内有效）。";
        notice.className = "notice-box ok";
      }
    } catch (error) {
      notice.textContent = error.message;
      notice.className = "notice-box error";
    }
  }

  async function doLoginVerify() {
    const email = document.getElementById("login-email")?.value.trim() || "";
    const code = document.getElementById("login-code")?.value.trim() || "";
    const notice = document.getElementById("login-notice");
    try {
      const data = await api("/auth/verify", { method: "POST", body: { email, code }, auth: false });
      setToken(data.token);
      state.user = data.user;
      state.points = data.points || 0;
      try {
        const merchant = await api("/community/merchant");
        state.merchant = merchant.merchant || null;
      } catch {
        state.merchant = null;
      }
      closeModal();
      toast("登录成功", "ok");
      await route();
    } catch (error) {
      notice.textContent = error.message;
      notice.className = "notice-box error";
    }
  }

  function openLogin() {
    modalRoot.innerHTML = `
      <div class="modal-layer" data-modal="login">
        <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="login-title">
          <button class="modal-close" type="button" data-action="modal-close" aria-label="关闭">${ico("close", 15)}</button>
          <h2 id="login-title">登录饭搭子</h2>
          <p>用邮箱验证码登录，换设备也能看到同一份积分。开发环境会把验证码直接填好。</p>
          <form id="login-form">
            <label class="field"><span>邮箱</span><input id="login-email" type="email" autocomplete="email" placeholder="you@example.com" /></label>
            <div class="modal-actions">
              <button class="btn btn-secondary" type="button" data-action="request-code">获取验证码</button>
            </div>
            <label class="field"><span>6 位验证码</span><input id="login-code" inputmode="numeric" maxlength="6" placeholder="123456" /></label>
            <div id="login-notice" class="notice-box hidden"></div>
            <div class="modal-actions">
              <button class="btn btn-primary" type="submit">登录</button>
            </div>
          </form>
        </div>
      </div>
    `;
    const notice = document.getElementById("login-notice");
    notice.classList.add("hidden");
    setTimeout(() => document.getElementById("login-email")?.focus(), 30);
  }

  function openPostPreview() {
    const draft = ensureDraft();
    const type = selectedType();
    const isMerchantType = type.startsWith("merchant_");
    const typeLabel = [...MERCHANT_TYPES, ...USER_TYPES].find(([key]) => key === type)?.[1] || type;
    const photos = state.photos || [];
    const offer = type === "merchant_offer" ? `
      <div class="preview-offer">
        <b>${esc(draft.dealTitle || "未填写优惠内容")}</b>
        <span>${draft.price === "" ? "—" : `¥${esc(draft.price)}`} / 份${draft.originalPrice ? ` · 原价 ¥${esc(draft.originalPrice)}` : ""}</span>
        <span>${esc(draft.validFrom || "")} → ${esc(draft.validUntil || "")}</span>
        <span>${draft.quotaPerDay ? `每天限 ${esc(draft.quotaPerDay)} 份` : "未设每日限量"} · ${esc(draft.usage || "未填写使用说明")}</span>
      </div>
    ` : "";
    modalRoot.innerHTML = `
      <div class="modal-layer" data-modal="preview">
        <div class="modal-card preview-modal" role="dialog" aria-modal="true" aria-labelledby="preview-title">
          <button class="modal-close" type="button" data-action="modal-close" aria-label="关闭">${ico("close", 15)}</button>
          <h2 id="preview-title">发布预览</h2>
          <div class="preview-post">
            <span class="type-pill ${type}">${esc(typeLabel)}</span>
            <h3>${esc(draft.title || "还没写标题")}</h3>
            <p>${esc(draft.body || "还没写正文")}</p>
            ${photos.length ? `<div class="preview-media">${photos.map((photo) => `<img src="${esc(safeUrl(photo.url))}" alt="" />`).join("")}</div>` : ""}
            ${offer}
            ${isMerchantType ? `<div class="preview-meta">将以认证商家身份发布；首 3 条内容先审后发。</div>` : `<div class="preview-meta">将以同学个人体验发布；请确保内容真实。</div>`}
          </div>
          <div class="modal-actions">
            <button class="btn btn-secondary" type="button" data-action="modal-close">继续编辑</button>
            <button class="btn btn-primary" type="button" data-action="preview-submit">${isMerchantType ? "提交审核" : "发布"}</button>
          </div>
        </div>
      </div>
    `;
  }

  function openReport(type, id) {
    state.reportTarget = { type, id };
    modalRoot.innerHTML = `
      <div class="modal-layer" data-modal="report">
        <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="report-title">
          <button class="modal-close" type="button" data-action="modal-close" aria-label="关闭">${ico("close", 15)}</button>
          <h2 id="report-title">举报这条内容</h2>
          <p>举报人会保密。食品安全、隐私和人身安全优先处理；恶意举报会降低权重。</p>
          <form id="report-form">
            <label class="field"><span>原因</span>
              <select id="report-reason">${REASONS.map(([value, text]) => `<option value="${value}" ${value === "other" ? "selected" : ""}>${text}</option>`).join("")}</select>
            </label>
            <label class="field"><span>补充说明（可选）</span><textarea id="report-detail" maxlength="300" placeholder="例如：现场价格与帖子不一致，或图片不是本人拍摄"></textarea></label>
            <div class="modal-actions">
              <button class="btn btn-primary" type="submit">提交举报</button>
              <button class="btn btn-secondary" type="button" data-action="modal-close">取消</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  function closeModal() {
    modalRoot.innerHTML = "";
    state.reportTarget = null;
  }

  async function submitReport() {
    if (!state.reportTarget) return;
    try {
      const reason = document.getElementById("report-reason")?.value || "other";
      const detail = document.getElementById("report-detail")?.value.trim() || "";
      const result = await api("/community/reports", {
        method: "POST",
        body: { targetType: state.reportTarget.type, targetId: state.reportTarget.id, reason, detail },
      });
      closeModal();
      toast(result.hidden ? "已收到举报，内容已先隐藏，管理员会优先处理" : "已收到举报，处理结果会通知你", "ok");
      if (result.hidden) setTimeout(() => { location.href = "/community"; }, 700);
      else await route();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function handleAction(action, el) {
    try {
      if (action === "login") return openLogin();
      if (action === "comment-sort") {
        state.detailSort = el.dataset.sort || "latest";
        return renderDetail(state.detailPostId, state.detailSort);
      }
      if (action === "preview-post") {
        captureDraft();
        return openPostPreview();
      }
      if (action === "preview-submit") {
        closeModal();
        const form = document.getElementById("composer-form");
        if (form) return submitComposer(form);
        return;
      }
      if (action === "logout") {
        setToken("");
        state.my = null;
        toast("已退出");
        location.href = "/community";
        return;
      }
      if (action === "campus-toggle") {
        state.showCampus = !state.showCampus;
        return renderFeed(false);
      }
      if (action === "campus") {
        state.campus = el.dataset.id || "";
        try { localStorage.setItem(CAMPUS_KEY, state.campus); } catch {}
        state.showCampus = false;
        state.restoreScroll = 0;
        return renderFeed(true);
      }
      if (action === "tab") {
        state.tab = el.dataset.tab || "recommend";
        state.restoreScroll = 0;
        return renderFeed(true);
      }
      if (action === "search-toggle") {
        state.searchOpen = !state.searchOpen;
        return renderFeed(false);
      }
      if (action === "search-clear") {
        state.q = "";
        state.searchOpen = false;
        return renderFeed(true);
      }
      if (action === "compose") {
        if (!state.user) return openLogin();
        location.href = "/community/new";
        return;
      }
      if (action === "want" || action === "helpful") {
        if (!state.user) return openLogin();
        const kind = action === "want" ? "want" : "helpful";
        await api(`/community/posts/${encodeURIComponent(el.dataset.id)}/react`, { method: "POST", body: { kind } });
        rememberScroll();
        return route();
      }
      if (action === "helpful-comment") {
        if (!state.user) return openLogin();
        await api(`/community/comments/${encodeURIComponent(el.dataset.id)}/react`, { method: "POST", body: { kind: "helpful" } });
        rememberScroll();
        return route();
      }
      if (action === "share") {
        const url = `${location.origin}/community/post/${el.dataset.id}`;
        if (navigator.share) {
          await navigator.share({ title: "饭搭子社区", text: "看看这条校园饭搭子动态", url });
        } else {
          await navigator.clipboard.writeText(url);
          toast("链接已复制");
        }
        return;
      }
      if (action === "follow") {
        if (!state.user) return openLogin();
        await api("/community/follows", { method: "POST", body: { targetType: el.dataset.type, targetId: el.dataset.id } });
        rememberScroll();
        return route();
      }
      if (action === "report") {
        if (!state.user) return openLogin();
        return openReport(el.dataset.targetType || "post", el.dataset.targetId || "");
      }
      if (action === "reply-comment") {
        if (!state.user) return openLogin();
        const body = window.prompt("以商家身份回复这条评论", "收到，我们看看怎么改。");
        if (!body || !body.trim()) return;
        await api(`/community/comments/${encodeURIComponent(el.dataset.id)}/reply`, { method: "POST", body: { body: body.trim() } });
        rememberScroll();
        toast("已回复", "ok");
        return route();
      }
      if (action === "status-comment") {
        await api(`/community/comments/${encodeURIComponent(el.dataset.id)}/status`, { method: "POST", body: { status: el.dataset.status } });
        rememberScroll();
        toast("建议状态已更新", "ok");
        return route();
      }
      if (action === "reply-post") {
        const body = window.prompt("以商家身份回复这条建议", "收到，我们研究一下。");
        if (!body || !body.trim()) return;
        await api(`/community/posts/${encodeURIComponent(el.dataset.id)}/reply`, { method: "POST", body: { body: body.trim() } });
        rememberScroll();
        toast("已回复", "ok");
        return route();
      }
      if (action === "status-post") {
        await api(`/community/posts/${encodeURIComponent(el.dataset.id)}/suggestion-status`, { method: "POST", body: { status: el.dataset.status } });
        rememberScroll();
        toast("建议状态已更新", "ok");
        return route();
      }
      if (action === "appeal") {
        const reason = window.prompt("说明为什么你认为这条处理需要复核（48 小时内）", "");
        if (!reason || !reason.trim()) return;
        await api("/community/appeals", { method: "POST", body: { actionId: Number(el.dataset.actionId), reason: reason.trim() } });
        toast("申诉已提交，由另一名管理员复核", "ok");
        return renderMe();
      }
      if (action === "kind") {
        captureDraft();
        state.composerType = el.dataset.kind;
        if (state.composerType === "merchant_offer" && !state.draft.dealTitle) {
          const vendor = findVendor(state.merchant?.vendor_id);
          state.draft.price = vendor?.price ? String(vendor.price) : state.draft.price;
        }
        return renderComposer();
      }
      if (action === "remove-photo") {
        captureDraft();
        state.photos.splice(Number(el.dataset.index), 1);
        return renderComposer();
      }
      if (action === "search") {
        return;
      }
      if (action === "modal-close") return closeModal();
    } catch (error) {
      toast(error.message || "操作失败", "error");
    }
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.readAsDataURL(file);
    });
  }

  async function uploadPhotos(files) {
    if (!state.user) return openLogin();
    const accepted = ["image/jpeg", "image/png", "image/webp"];
    for (const file of Array.from(files || [])) {
      if (state.photos.length >= 9) break;
      if (!accepted.includes(file.type)) {
        toast(`${file.name} 不是 JPG/PNG/WebP`, "error");
        continue;
      }
      if (file.size > 1_500_000) {
        toast(`${file.name} 超过 1.5MB`, "error");
        continue;
      }
      try {
        toast("正在上传图片…");
        const data = await fileToBase64(file);
        const result = await api("/uploads", {
          method: "POST",
          body: { name: file.name, type: file.type, data },
        });
        state.photos.push(result.photo);
      } catch (error) {
        toast(error.message, "error");
      }
    }
    captureDraft();
    await renderComposer();
    toast("图片已就绪", "ok");
  }

  async function submitComposer(form) {
    if (!state.user) return openLogin();
    captureDraft();
    const draft = ensureDraft();
    const type = selectedType();
    if (!draft.title.trim() || !draft.body.trim()) return toast("标题和正文都要写一点", "error");
    if (!draft.authorize) return toast("请确认图片授权", "error");
    if (!draft.rules) return toast("请先阅读社区公约", "error");
    if (type === "user_review" && !state.photos.length) return toast("晒图请至少上传 1 张照片", "error");
    if ((type === "merchant_offer" || type === "merchant_new") && !state.photos.length && !draft.useVendorImage) {
      return toast("请上传封面，或勾选使用店铺封面", "error");
    }
    const payload = {
      type,
      campusId: state.campus || currentCampus()?.id || "",
      vendorId: type.startsWith("merchant_") ? state.merchant?.vendor_id : draft.vendorId || undefined,
      title: draft.title.trim(),
      body: draft.body.trim(),
      photoIds: state.photos.map((photo) => photo.id),
      useVendorImage: Boolean(draft.useVendorImage),
    };
    if (type === "merchant_offer") {
      payload.dealTitle = draft.dealTitle.trim();
      payload.price = draft.price === "" ? NaN : Number(draft.price);
      payload.originalPrice = draft.originalPrice === "" ? null : Number(draft.originalPrice);
      payload.validFrom = draft.validFrom;
      payload.validUntil = draft.validUntil;
      payload.quotaPerDay = draft.quotaPerDay === "" ? null : Number(draft.quotaPerDay);
      payload.usage = draft.usage.trim();
    }
    const button = form.querySelector("button[type=submit]");
    if (button) { button.disabled = true; button.textContent = "提交中…"; }
    try {
      const result = await api("/community/posts", { method: "POST", body: payload });
      state.draft = null;
      state.photos = [];
      const post = result.post;
      toast(post.status === "published" ? "已发布" : "已提交审核，通过后会出现在信息流", "ok");
      location.href = post.status === "published" ? `/community/post/${post.id}` : "/community/me";
    } catch (error) {
      toast(error.message, "error");
      if (button) { button.disabled = false; button.textContent = type.startsWith("merchant_") ? "提交审核" : "发布"; }
    }
  }

  async function submitComment(form) {
    if (!state.user) return openLogin();
    const body = form.querySelector("#comment-input")?.value.trim() || "";
    const kind = form.querySelector("#comment-kind")?.value || "comment";
    if (!body) return toast("先写两句再发", "error");
    const postId = form.dataset.postId;
    const photoIds = [];
    const accepted = ["image/jpeg", "image/png", "image/webp"];
    try {
      const files = Array.from(form.querySelector("#comment-photos")?.files || []).slice(0, 3);
      for (const file of files) {
        if (!accepted.includes(file.type)) return toast(`${file.name} 不是 JPG/PNG/WebP`, "error");
        if (file.size > 1_500_000) return toast(`${file.name} 超过 1.5MB`, "error");
        const data = await fileToBase64(file);
        const result = await api("/uploads", {
          method: "POST",
          body: { name: file.name, type: file.type, data },
        });
        photoIds.push(result.photo.id);
      }
      await api(`/community/posts/${encodeURIComponent(postId)}/comments`, { method: "POST", body: { body, kind, photoIds } });
      rememberScroll();
      toast("已发布", "ok");
      await route();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function route() {
    const raw = location.pathname.replace(/\/+$/, "") || "/community";
    if (raw.startsWith("/community/post/")) {
      return renderDetail(decodeURIComponent(raw.slice("/community/post/".length)));
    }
    if (raw === "/community/new") return renderComposer();
    if (raw === "/community/me") return renderMe();
    if (raw === "/community/rules") return renderRules();
    return renderFeed();
  }

  async function boot() {
    try {
      const campusData = await api("/campuses", { auth: false });
      state.campuses = campusData.campuses || [];
      let stored = "";
      try { stored = localStorage.getItem(CAMPUS_KEY) || ""; } catch {}
      state.campus = state.campuses.some((item) => item.id === stored) ? stored : (state.campuses[0]?.id || "");
    } catch {
      state.campuses = [];
    }
    if (state.token) {
      try {
        const data = await api("/auth/me");
        state.user = data.user;
        state.points = data.points || 0;
        try {
          const merchant = await api("/community/merchant");
          state.merchant = merchant.merchant || null;
        } catch {
          state.merchant = null;
        }
        if (state.merchant && state.composerType === "user_review") {
          state.composerType = "merchant_offer";
        }
      } catch {
        setToken("");
      }
    }
    await route();
  }

  app.addEventListener("click", (event) => {
    const actionEl = event.target.closest("[data-action]");
    if (actionEl) {
      event.preventDefault();
      void handleAction(actionEl.dataset.action, actionEl);
      return;
    }
    const card = event.target.closest("[data-href]");
    if (card && !event.target.closest("button,a")) {
      location.href = card.dataset.href;
    }
  });

  app.addEventListener("submit", (event) => {
    if (event.target.id === "composer-form") {
      event.preventDefault();
      void submitComposer(event.target);
      return;
    }
    if (event.target.id === "comment-form") {
      event.preventDefault();
      void submitComment(event.target);
      return;
    }
    if (event.target.matches("[data-search-form]")) {
      event.preventDefault();
      state.q = document.getElementById("feed-search")?.value.trim() || "";
      state.restoreScroll = 0;
      void renderFeed(true);
    }
  });

  app.addEventListener("input", (event) => {
    if (event.target.closest("#composer-form")) {
      captureDraft();
      if (event.target.id === "post-title" || event.target.id === "post-body") {
        const label = event.target.closest(".form-section")?.querySelector("em");
        if (label) label.textContent = `${event.target.value.length} / ${event.target.id === "post-title" ? 60 : 500}`;
      }
    }
  });

  app.addEventListener("change", (event) => {
    if (event.target.id === "photo-input") {
      void uploadPhotos(event.target.files);
      event.target.value = "";
    }
  });

  modalRoot.addEventListener("click", (event) => {
    const actionEl = event.target.closest("[data-action]");
    if (actionEl) {
      event.preventDefault();
      if (actionEl.dataset.action === "modal-close") closeModal();
      if (actionEl.dataset.action === "request-code") void doLoginRequest();
      return;
    }
    if (event.target.classList.contains("modal-layer")) closeModal();
  });

  modalRoot.addEventListener("submit", (event) => {
    if (event.target.id === "login-form") {
      event.preventDefault();
      void doLoginVerify();
    }
    if (event.target.id === "report-form") {
      event.preventDefault();
      void submitReport();
    }
  });

  void boot();
})();

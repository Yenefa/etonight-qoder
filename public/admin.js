(() => {
  const API = location.hostname.endsWith(".qoder.website") || location.hostname.endsWith(".qoder.zone")
    ? "/functions/v1/app/api"
    : "/api";
  const $ = (id) => document.getElementById(id);
  const state = { campaigns: [], adminToken: (() => { try { return localStorage.getItem("te-admin-token") || ""; } catch { return ""; } })() };
  const esc = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

  async function api(path, { method = "GET", body } = {}) {
    const headers = body === undefined ? {} : { "Content-Type": "application/json" };
    if (state.adminToken) headers["x-admin-token"] = state.adminToken;
    const response = await fetch(API + path, {
      method,
      headers,
      credentials: "same-origin",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "操作失败");
    return data;
  }

  function notice(element, message, type = "error") {
    element.textContent = message;
    element.className = `notice ${type}`;
    element.classList.remove("hidden");
  }

  function hideNotice(element) { element.classList.add("hidden"); }

  function showLogin() {
    $("login-card").classList.remove("hidden");
    $("dashboard").classList.add("hidden");
  }

  function showDashboard() {
    $("login-card").classList.add("hidden");
    $("dashboard").classList.remove("hidden");
    loadSubmissions();
    loadCampaigns();
    loadAudit();
  }

  const STATUS_LABEL = { pending: "待审核", approved: "已通过", rejected: "已驳回", revoked: "已撤销", merged: "已合并" };

  async function loadSubmissions() {
    const status = $("status-filter").value;
    const data = await api(`/admin/submissions${status ? `?status=${encodeURIComponent(status)}` : ""}`);
    const list = $("submission-list");
    list.innerHTML = "";
    if (!data.submissions.length) {
      list.innerHTML = '<p class="muted">没有符合条件的提交。</p>';
      return;
    }
    for (const item of data.submissions) {
      const node = document.createElement("div");
      node.className = "submission";
      node.innerHTML = `
        <h3>${esc(item.name)} <span class="pill ${item.status === "approved" ? "ok" : item.status === "pending" ? "" : "bad"}">${esc(STATUS_LABEL[item.status] || item.status)}</span></h3>
        <div class="meta">
          <span>${esc(item.email || item.user_id)} · ${esc(item.campus_id)}</span>
          <span>${esc(item.kind)} / ${esc(item.region)} / ${esc(item.category)}</span>
          <span>¥${esc(item.price)}/人</span>
          <span>${new Date(item.created_at * 1000).toLocaleString("zh-CN")}</span>
        </div>
        <p class="muted">${esc(item.address || "无地址")} · ${esc(item.lat)}, ${esc(item.lng)} · ${esc(item.location_note || "无位置说明")}</p>
        ${item.description ? `<p>${esc(item.description)}</p>` : ""}
        ${item.duplicate_of ? `<p class="notice dev">疑似重复：${esc(item.duplicate_of)}（${esc(item.duplicate_reason || "")}）</p>` : ""}
        ${item.review_note ? `<p class="muted">备注：${esc(item.review_note)}</p>` : ""}
        <div class="photo-grid">${item.photos.map((photo) => `<img src="${esc(photo.url)}" alt="" />`).join("")}</div>
        <div class="actions">
          ${item.status === "pending" ? `<button data-review="approve" data-id="${esc(item.id)}">通过 +50</button><button class="danger" data-review="reject" data-id="${esc(item.id)}">驳回</button>` : ""}
          ${item.status === "approved" ? `<button class="danger" data-review="revoke" data-id="${esc(item.id)}">撤销并扣回</button>` : ""}
          ${item.duplicate_of && (item.status === "pending" || item.status === "approved") ? `<button class="secondary" data-merge="${esc(item.id)}" data-target="${esc(item.duplicate_of)}">合并到 ${esc(item.duplicate_of)}</button>` : ""}
        </div>
      `;
      list.append(node);
    }
  }

  async function review(id, action) {
    const note = window.prompt("审核备注（可留空）", action === "approve" ? "资料核实通过" : "");
    if (note === null) return;
    try {
      await api(`/admin/submissions/${encodeURIComponent(id)}/review`, {
        method: "POST",
        body: { action, note },
      });
      notice($("submission-notice"), action === "approve" ? "已通过并 +50 积分。" : action === "revoke" ? "已撤销并扣回积分。" : "已驳回。", "ok");
      await loadSubmissions();
      await loadAudit();
    } catch (error) {
      notice($("submission-notice"), error.message);
    }
  }

  async function merge(id, target) {
    const targetId = window.prompt("合并到哪个提交 ID？", target || "");
    if (!targetId) return;
    try {
      await api(`/admin/submissions/${encodeURIComponent(id)}/merge`, { method: "POST", body: { targetId } });
      notice($("submission-notice"), "已标记合并。", "ok");
      await loadSubmissions();
    } catch (error) {
      notice($("submission-notice"), error.message);
    }
  }

  function resetCampaignForm() {
    $("campaign-form-title").textContent = "新建活动";
    $("c-id").value = "";
    $("c-title").value = "";
    $("c-subtitle").value = "";
    $("c-image").value = "";
    $("c-cta").value = "去看看";
    $("c-link-type").value = "internal";
    $("c-link-url").value = "ingredients";
    $("c-campus").value = "";
    $("c-priority").value = "10";
    $("c-starts").value = "2026-11-01T00:00:00+08:00";
    $("c-ends").value = "2026-12-31T23:59:59+08:00";
    $("c-enabled").value = "true";
    hideNotice($("campaign-notice"));
  }

  function editCampaign(campaign) {
    $("campaign-form-title").textContent = `编辑活动 · ${campaign.id}`;
    $("c-id").value = campaign.id;
    $("c-title").value = campaign.title || "";
    $("c-subtitle").value = campaign.subtitle || "";
    $("c-image").value = campaign.image || "";
    $("c-cta").value = campaign.ctaLabel || "";
    $("c-link-type").value = campaign.linkType || "internal";
    $("c-link-url").value = campaign.linkUrl || "";
    $("c-campus").value = campaign.campusId || "";
    $("c-priority").value = campaign.priority ?? 0;
    $("c-starts").value = campaign.startsAt || "";
    $("c-ends").value = campaign.endsAt || "";
    $("c-enabled").value = campaign.enabled ? "true" : "false";
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function loadCampaigns() {
    const data = await api("/admin/campaigns");
    state.campaigns = data.campaigns || [];
    const list = $("campaign-list");
    list.innerHTML = "";
    if (!state.campaigns.length) {
      list.innerHTML = '<p class="muted">还没有活动。</p>';
      return;
    }
    for (const campaign of state.campaigns) {
      const node = document.createElement("div");
      node.className = "submission";
      node.innerHTML = `
        <h3>${esc(campaign.title)} <span class="pill ${campaign.enabled ? "ok" : "bad"}">${campaign.enabled ? "启用" : "停用"}</span></h3>
        <div class="meta">
          <span>${esc(campaign.id)}</span><span>优先级 ${esc(campaign.priority)}</span>
          <span>${esc(campaign.campusId || "全校区")}</span>
          <span>${esc(campaign.startsAt)} → ${esc(campaign.endsAt)}</span>
        </div>
        <p class="muted">${esc(campaign.subtitle || "")}</p>
        <div class="actions">
          <button class="secondary" data-edit="${esc(campaign.id)}">编辑</button>
          <button class="danger" data-delete="${esc(campaign.id)}">删除</button>
        </div>
      `;
      list.append(node);
    }
  }

  async function saveCampaign() {
    const payload = {
      id: $("c-id").value.trim() || undefined,
      title: $("c-title").value.trim(),
      subtitle: $("c-subtitle").value.trim() || null,
      image: $("c-image").value.trim() || null,
      ctaLabel: $("c-cta").value.trim(),
      linkType: $("c-link-type").value,
      linkUrl: $("c-link-url").value.trim(),
      campusId: $("c-campus").value.trim() || null,
      priority: Number($("c-priority").value) || 0,
      startsAt: $("c-starts").value.trim(),
      endsAt: $("c-ends").value.trim(),
      enabled: $("c-enabled").value === "true",
    };
    try {
      await api("/admin/campaigns", { method: "POST", body: payload });
      notice($("campaign-notice"), "活动已保存。", "ok");
      await loadCampaigns();
      await loadAudit();
    } catch (error) {
      notice($("campaign-notice"), error.message);
    }
  }

  async function deleteCampaign(id) {
    if (!window.confirm(`删除活动 ${id}？`)) return;
    try {
      await api("/admin/campaigns/delete", { method: "POST", body: { id } });
      await loadCampaigns();
      await loadAudit();
    } catch (error) {
      notice($("campaign-notice"), error.message);
    }
  }

  async function loadAudit() {
    const data = await api("/admin/audit");
    const list = $("audit-list");
    if (!data.entries.length) {
      list.innerHTML = '<p class="muted">还没有操作。</p>';
      return;
    }
    list.innerHTML = `<table class="table"><thead><tr><th>时间</th><th>动作</th><th>目标</th><th>备注</th></tr></thead><tbody>
      ${data.entries.map((entry) => `<tr><td>${new Date(entry.created_at * 1000).toLocaleString("zh-CN")}</td><td>${esc(entry.action)}</td><td>${esc(entry.target || "")}</td><td>${esc(entry.detail || "")}</td></tr>`).join("")}
    </tbody></table>`;
  }

  $("login").addEventListener("click", async () => {
    try {
      const data = await api("/admin/login", { method: "POST", body: { passcode: $("passcode").value } });
      state.adminToken = data.token || "";
      try { if (state.adminToken) localStorage.setItem("te-admin-token", state.adminToken); } catch {}
      $("passcode").value = "";
      showDashboard();
    } catch (error) {
      notice($("login-notice"), error.message);
    }
  });

  $("logout").addEventListener("click", async () => {
    try { await api("/admin/logout", { method: "POST" }); } catch {}
    state.adminToken = "";
    try { localStorage.removeItem("te-admin-token"); } catch {}
    showLogin();
  });

  $("reload-submissions").addEventListener("click", loadSubmissions);
  $("status-filter").addEventListener("change", loadSubmissions);
  $("save-campaign").addEventListener("click", saveCampaign);
  $("reset-campaign").addEventListener("click", resetCampaignForm);

  document.querySelectorAll(".tabs button").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll(".tabs button").forEach((item) => item.classList.toggle("active", item === button));
      for (const tab of ["submissions", "campaigns", "audit"]) {
        $(`tab-${tab}`).classList.toggle("hidden", tab !== button.dataset.tab);
      }
      if (button.dataset.tab === "audit") loadAudit();
    });
  });

  $("submission-list").addEventListener("click", (event) => {
    const reviewButton = event.target.closest("[data-review]");
    if (reviewButton) {
      review(reviewButton.dataset.id, reviewButton.dataset.review);
      return;
    }
    const mergeButton = event.target.closest("[data-merge]");
    if (mergeButton) merge(mergeButton.dataset.merge, mergeButton.dataset.target);
  });

  $("campaign-list").addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-edit]");
    if (editButton) {
      const campaign = state.campaigns.find((item) => item.id === editButton.dataset.edit);
      if (campaign) editCampaign(campaign);
      return;
    }
    const deleteButton = event.target.closest("[data-delete]");
    if (deleteButton) deleteCampaign(deleteButton.dataset.delete);
  });

  api("/admin/me")
    .then(() => showDashboard())
    .catch(() => {
      state.adminToken = "";
      try { localStorage.removeItem("te-admin-token"); } catch {}
      showLogin();
    });
})();

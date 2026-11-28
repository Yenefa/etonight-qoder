(() => {
  const API = location.hostname.endsWith(".qoder.website") || location.hostname.endsWith(".qoder.zone")
    ? "/functions/v1/app/api"
    : "/api";
  const $ = (id) => document.getElementById(id);
  const state = { campaigns: [], adminToken: (() => { try { return localStorage.getItem("te-admin-token") || ""; } catch { return ""; } })() };
  const IS_SITES = API !== "/api";
  const vendors = { rows: [], campuses: [], loaded: false, editing: null, health: "all", backfill: null, backfillRequest: 0 };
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

  const KIND_LABEL = { stall: "摊位", shop: "门店", canteen: "食堂档口" };

  const campusName = (id) => vendors.campuses.find((item) => item.id === id)?.name || id;
  const isDemo = (item) => item.demo === "true";
  const hasPrice = (item) => Number(item.price) > 0;
  const hasHours = (item) => String(item.hours || "").trim() !== "";
  const hasCoords = (item) => String(item.latitude || "").trim() !== "";

  const HEALTH_CHECKS = {
    all: { label: "全部", test: () => true },
    missingPrice: { label: "缺价格", test: (item) => !isDemo(item) && !hasPrice(item) },
    missingHours: { label: "缺营业时间", test: (item) => !isDemo(item) && !hasHours(item) },
    missingCoords: { label: "缺坐标", test: (item) => !isDemo(item) && !hasCoords(item) },
    pending: { label: "待核实", test: (item) => !isDemo(item) && item.verification_status === "pending" },
    demo: { label: "示例数据", test: (item) => isDemo(item) },
  };

  function renderHealth() {
    $("v-health-chips").innerHTML = Object.entries(HEALTH_CHECKS)
      .map(([key, check]) => {
        const count = key === "all"
          ? vendors.rows.length
          : vendors.rows.filter(check.test).length;
        return `<button data-health="${key}" class="${vendors.health === key ? "active" : ""}">${check.label} <b>${count}</b></button>`;
      })
      .join("");
  }

  function gapsOf(item) {
    if (isDemo(item)) return ["示例"];
    const gaps = [];
    if (!hasPrice(item)) gaps.push("价格");
    if (!hasHours(item)) gaps.push("时间");
    if (!hasCoords(item)) gaps.push("坐标");
    if (item.verification_status === "pending") gaps.push("待核实");
    return gaps;
  }

  function filteredVendors() {
    const keyword = $("v-search").value.trim().toLowerCase();
    const campusId = $("v-campus-filter").value;
    const healthCheck = HEALTH_CHECKS[vendors.health] || HEALTH_CHECKS.all;
    return vendors.rows.filter((item) => {
      if (!healthCheck.test(item)) return false;
      if (campusId && !(item.campusIds || []).includes(campusId)) return false;
      if (!keyword) return true;
      return [item.name, item.id, item.region, item.category].join(" ").toLowerCase().includes(keyword);
    });
  }

  function csvCell(value) {
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    const raw = String(value ?? "");
    const safe = /^\s*[=+@-]/.test(raw) ? `'${raw}` : raw;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  }

  function parseCsvText(text) {
    const source = text.replace(/^\uFEFF/, "");
    const rows = [];
    let row = [];
    let cell = "";
    let quoted = false;
    let closed = false;
    for (let index = 0; index < source.length; index += 1) {
      const char = source[index];
      if (quoted) {
        if (char === '"' && source[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else if (char === '"') {
          quoted = false;
          closed = true;
        } else cell += char;
      } else if (char === '"' && !cell && !closed) quoted = true;
      else if (char === ",") {
        row.push(cell);
        cell = "";
        closed = false;
      } else if (char === "\n") {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = "";
        closed = false;
      } else if (char !== "\r") {
        if (char === '"' || (closed && char.trim())) throw new Error("CSV 引号格式不正确");
        cell += char;
      }
    }
    if (quoted) throw new Error("CSV 存在未闭合的引号");
    if (cell || row.length) rows.push([...row, cell]);
    return rows.filter((items) => items.some((item) => item.trim() !== ""));
  }

  function backfillRowsFromCsv(text) {
    const rows = parseCsvText(text);
    if (rows.length < 2) throw new Error("补数 CSV 至少需要一行商家数据");
    const headers = rows[0].map((item) => item.trim());
    if (new Set(headers).size !== headers.length) throw new Error("补数 CSV 存在重复列名");
    const required = ["商家ID", "补数基线", "价格", "价格上限", "营业时间"];
    const missing = required.filter((name) => !headers.includes(name));
    if (missing.length) throw new Error(`补数 CSV 缺少必要列：${missing.join("、")}`);
    if (rows.length - 1 > 500) throw new Error("一次最多补数 500 家商家");
    const column = (name) => headers.indexOf(name);
    const patches = rows.slice(1).map((cells) => {
      if (cells.length !== headers.length) throw new Error("补数 CSV 有行列数不一致，请重新导出");
      const patch = {};
      for (const [name, key] of [["价格", "price"], ["价格上限", "priceMax"], ["营业时间", "hours"]]) {
        const value = cells[column(name)].trim();
        if (value) patch[key] = value;
      }
      return { id: cells[column("商家ID")].trim(), baseline: cells[column("补数基线")].trim(), patch };
    });
    return patches;
  }

  function resetBackfill() {
    vendors.backfillRequest += 1;
    vendors.backfill = null;
    $("v-backfill-file").value = "";
    $("v-backfill-card").classList.add("hidden");
    $("v-backfill-preview").innerHTML = "";
    $("v-backfill-summary").textContent = "只更新价格、价格上限和营业时间；空白保持原值。";
    $("v-backfill-apply").classList.add("hidden");
    $("v-backfill-apply").disabled = false;
    $("v-backfill-cancel").classList.add("hidden");
    hideNotice($("v-backfill-notice"));
  }

  function renderBackfill(data, filename) {
    const fields = data.changes.flatMap((change) => change.fields.map((field) => ({ ...change, ...field })));
    $("v-backfill-summary").textContent = `${filename} · ${data.count} 家商家 · ${fields.length} 项变更`;
    $("v-backfill-preview").innerHTML = `<div style="overflow:auto"><table class="table" id="v-backfill-table">
      <thead><tr><th>商家</th><th>字段</th><th>原值</th><th>新值</th></tr></thead><tbody>
      ${fields.map((item) => `<tr><td><strong>${esc(item.name)}</strong><br /><span class="muted">${esc(item.id)}</span></td><td>${esc(item.label)}</td><td>${esc(item.before || "未填写")}</td><td><strong>${esc(item.after)}</strong></td></tr>`).join("")}
      </tbody></table></div>`;
    $("v-backfill-card").classList.remove("hidden");
    $("v-backfill-apply").classList.remove("hidden");
    $("v-backfill-cancel").classList.remove("hidden");
    $("v-backfill-card").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function previewBackfill(file) {
    resetBackfill();
    const request = vendors.backfillRequest;
    if (!file) return;
    $("v-backfill-card").classList.remove("hidden");
    if (file.size > 1_000_000) {
      notice($("v-backfill-notice"), "补数 CSV 不能超过 1MB。");
      return;
    }
    try {
      const rows = backfillRowsFromCsv(await file.text());
      if (request !== vendors.backfillRequest) return;
      const data = await api("/admin/vendors/backfill", { method: "POST", body: { preview: true, rows } });
      if (request !== vendors.backfillRequest) return;
      vendors.backfill = { rows };
      renderBackfill(data, file.name);
    } catch (error) {
      if (request === vendors.backfillRequest) notice($("v-backfill-notice"), error.message);
    }
  }

  async function applyBackfill() {
    if (!vendors.backfill) return;
    const button = $("v-backfill-apply");
    const importButton = $("v-import");
    vendors.backfillRequest += 1;
    button.disabled = true;
    importButton.disabled = true;
    hideNotice($("v-backfill-notice"));
    let data;
    try {
      data = await api("/admin/vendors/backfill", {
        method: "POST",
        body: { preview: false, rows: vendors.backfill.rows },
      });
    } catch (error) {
      notice($("v-backfill-notice"), error.message);
      button.disabled = false;
      return;
    } finally {
      importButton.disabled = false;
    }
    resetBackfill();
    let refreshError = "";
    try {
      await loadVendors();
    } catch (error) {
      refreshError = `数据已写入，但列表刷新失败，请手动刷新。${error.message}`;
    }
    const audit = data.auditError ? ` ${data.auditError}` : "";
    const reload = data.reloadError ? ` ${data.reloadError}` : "";
    notice($("v-notice"), `已批量补数 ${data.count} 家。${data.summary || ""}${refreshError ? ` ${refreshError}` : ""}${reload}${audit}`, refreshError || data.reloadError ? "dev" : "ok");
  }

  function exportVendors() {
    const rows = filteredVendors();
    if (!rows.length) {
      notice($("v-notice"), "当前筛选没有可导出的商家。", "dev");
      return;
    }
    const header = ["商家ID", "校区", "名称", "区域", "分类", "价格", "价格上限", "营业时间", "纬度", "经度", "核实状态", "待补字段", "补数基线"];
    const lines = rows.map((item) => [
      item.id,
      (item.campusIds || []).map(campusName).join("、"),
      item.name,
      item.region,
      item.category,
      hasPrice(item) ? item.price : "",
      item.price_max ?? "",
      item.hours || "",
      item.latitude ?? "",
      item.longitude ?? "",
      item.verification_status || "",
      gapsOf(item).join("|"),
      item.backfill_baseline || "",
    ].map(csvCell).join(","));
    const blob = new Blob(["\uFEFF", header.join(","), "\r\n", lines.join("\r\n"), "\r\n"], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const slug = vendors.health.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    link.href = url;
    link.download = `vendors-${slug}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    notice($("v-notice"), `已导出 ${rows.length} 家当前筛选结果。`, "ok");
  }

  function fillCampusFilter() {
    const select = $("v-campus-filter");
    const current = select.value;
    select.innerHTML = '<option value="">全部校区</option>' +
      vendors.campuses.map((item) => `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join("");
    select.value = vendors.campuses.some((item) => item.id === current) ? current : "";
  }

  function currentCampus() {
    return vendors.campuses.find((item) => item.id === $("v-campus").value) || vendors.campuses[0] || null;
  }

  function fillChoices(id, values, selected) {
    const select = $(id);
    const list = [...new Set((values || []).filter(Boolean))];
    if (selected && !list.includes(selected)) list.unshift(selected);
    select.innerHTML = list.map((value) => `<option value="${esc(value)}">${esc(value)}</option>`).join("");
    if (selected) select.value = selected;
  }

  function syncChoices(selectedRegion, selectedCategory) {
    const campus = currentCampus();
    fillChoices("v-region", campus?.regions || [], selectedRegion ?? $("v-region").value);
    fillChoices("v-category", (campus?.categories || []).map((item) => item.name), selectedCategory ?? $("v-category").value);
  }

  function suggestId(kind) {
    const prefix = kind === "stall" ? "stall" : kind === "canteen" ? "canteen" : "shop";
    const pattern = new RegExp(`^${prefix}-(\\d+)$`);
    let max = 0;
    for (const row of vendors.rows) {
      const match = String(row.id || "").match(pattern);
      if (match) max = Math.max(max, Number(match[1]));
    }
    return `${prefix}-${String(max + 1).padStart(2, "0")}`;
  }

  async function loadVendors() {
    resetBackfill();
    if (IS_SITES) {
      $("v-new").classList.add("hidden");
      $("v-export").classList.add("hidden");
      $("v-import").classList.add("hidden");
      $("v-table").innerHTML = "";
      $("v-summary").textContent = "";
      $("v-health-chips").innerHTML = "";
      $("v-health-card").classList.add("hidden");
      notice($("v-notice"), "商家工作台只在本机 Python 服务中可用：Sites 线上版本不能改数据，请在本机改好后重新发布。", "dev");
      return;
    }
    hideNotice($("v-notice"));
    const data = await api("/admin/vendors");
    vendors.rows = data.vendors || [];
    vendors.campuses = data.campuses || [];
    vendors.loaded = true;
    fillCampusFilter();
    renderHealth();
    renderVendors();
    const counts = data.counts || {};
    $("v-summary").textContent = `共 ${counts.total ?? vendors.rows.length} 条 · 启用 ${counts.enabled ?? 0} · 摊位 ${counts.stall ?? 0} · 示例 ${counts.demo ?? 0}`;
  }

  function renderVendors() {
    const rows = filteredVendors();
    const table = $("v-table");
    if (!rows.length) {
      table.innerHTML = '<tbody><tr><td class="muted">没有匹配的商家。</td></tr></tbody>';
      return;
    }
    table.innerHTML = `<thead><tr><th>照片</th><th>商家</th><th>类型 / 区域 / 分类</th><th>价格</th><th>缺口</th><th>操作</th></tr></thead><tbody>
      ${rows.map((item) => `<tr>
        <td>${item.image ? `<img src="${esc(item.image)}" alt="" style="width:56px;height:42px;object-fit:cover;border-radius:8px;border:1px solid var(--line)" />` : "—"}</td>
        <td><strong>${esc(item.name)}</strong><br /><span class="muted">${esc(item.id)}${item.demo === "true" ? " · demo" : ""}</span><br /><span class="muted">${esc((item.campusIds || []).map(campusName).join("、") || "—")}</span></td>
        <td>${esc(KIND_LABEL[item.kind] || item.kind)} · ${esc(item.region)}<br /><span class="muted">${esc(item.category)}</span></td>
        <td>${hasPrice(item) ? `¥${esc(item.price)}${item.price_max ? `–${esc(item.price_max)}` : ""}` : '<span class="pill bad">价格待核实</span>'}</td>
        <td>${gapsOf(item).map((gap) => `<span class="pill">${esc(gap)}</span>`).join(" ") || "—"}</td>
        <td><button class="secondary" data-vedit="${esc(item.id)}">编辑</button> <button class="danger" data-vdel="${esc(item.id)}">删除</button></td>
      </tr>`).join("")}
    </tbody>`;
  }

  function openEditor(item) {
    vendors.editing = item || null;
    $("v-editor-title").textContent = item ? `编辑商家 · ${item.id}` : "新增商家";
    $("v-id").value = item?.id || "";
    $("v-id").disabled = Boolean(item);
    $("v-name").value = item?.name || "";
    $("v-kind").value = item?.kind || "stall";
    $("v-campus").innerHTML = vendors.campuses
      .map((campus) => `<option value="${esc(campus.id)}">${esc(campus.name)}</option>`)
      .join("");
    $("v-campus").value = item?.campusIds?.[0] || vendors.campuses[0]?.id || "";
    syncChoices(item?.region, item?.category);
    $("v-price").value = item?.price ?? "";
    $("v-price-max").value = item?.price_max ?? "";
    $("v-tags").value = item?.tags || "";
    $("v-description").value = item?.description || "";
    $("v-location-label").value = item?.location_label || "";
    $("v-address").value = item?.address || "";
    $("v-floor").value = item?.floor || "";
    $("v-window").value = item?.window || "";
    $("v-location-precision").value = item?.location_precision || "gate";
    $("v-location-note").value = item?.location_note || "";
    $("v-hours").value = item?.hours || "";
    $("v-hours-note").value = item?.hours_note || "";
    $("v-latitude").value = item?.latitude || "";
    $("v-longitude").value = item?.longitude || "";
    $("v-accuracy").value = item?.accuracy_m || "";
    $("v-coord-source").value = item?.coord_source || "";
    $("v-image").value = item?.image || "";
    $("v-credit").value = item?.photo_credit || "";
    $("v-license").value = item?.photo_license || "";
    $("v-taken-at").value = item?.photo_taken_at || "";
    $("v-verify-status").value = item?.verification_status || "pending";
    $("v-verify-method").value = item?.verification_method || "";
    $("v-verify-source").value = item?.verification_source || "";
    $("v-verified-at").value = item?.verified_at || "";
    $("v-demo").value = item?.demo === "true" ? "true" : "false";
    $("v-enabled").value = item?.enabled === "false" ? "false" : "true";
    if (item?.image) $("v-preview").src = item.image;
    else $("v-preview").removeAttribute("src");
    $("v-photo").value = "";
    $("v-delete").classList.toggle("hidden", !item);
    hideNotice($("v-editor-notice"));
    $("v-editor").classList.remove("hidden");
    $("v-editor").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function saveVendor() {
    const required = [
      ["v-name", "名称"],
      ["v-description", "描述"],
      ["v-price", "价格"],
      ["v-image", "图片"],
    ].filter(([id]) => !$(id).value.trim()).map(([, label]) => label);
    if (required.length) {
      notice($("v-editor-notice"), `还差：${required.join("、")}`);
      return;
    }
    const payload = {
      id: $("v-id").value.trim() || undefined,
      name: $("v-name").value.trim(),
      kind: $("v-kind").value,
      campusId: $("v-campus").value,
      region: $("v-region").value,
      category: $("v-category").value,
      price: Number($("v-price").value),
      priceMax: $("v-price-max").value.trim() ? Number($("v-price-max").value) : null,
      description: $("v-description").value.trim(),
      tags: $("v-tags").value.trim(),
      locationLabel: $("v-location-label").value.trim(),
      address: $("v-address").value.trim(),
      floor: $("v-floor").value.trim(),
      window: $("v-window").value.trim(),
      locationPrecision: $("v-location-precision").value,
      locationNote: $("v-location-note").value.trim(),
      hours: $("v-hours").value.trim(),
      hoursNote: $("v-hours-note").value.trim(),
      latitude: $("v-latitude").value.trim(),
      longitude: $("v-longitude").value.trim(),
      accuracyM: $("v-accuracy").value.trim(),
      coordSource: $("v-coord-source").value,
      image: $("v-image").value.trim(),
      photoCredit: $("v-credit").value.trim(),
      photoLicense: $("v-license").value.trim(),
      photoTakenAt: $("v-taken-at").value.trim(),
      verificationStatus: $("v-verify-status").value,
      verificationMethod: $("v-verify-method").value,
      verificationSource: $("v-verify-source").value.trim(),
      verifiedAt: $("v-verified-at").value.trim(),
      demo: $("v-demo").value === "true",
      enabled: $("v-enabled").value === "true",
    };
    try {
      const data = await api("/admin/vendors/save", { method: "POST", body: payload });
      await loadVendors();
      $("v-editor").classList.add("hidden");
      const hint = data.warningCount ? `（${data.warningCount} 个提示，多为未填营业时间等）` : "";
      notice($("v-notice"), `已保存 ${data.id}。${data.summary || ""}${hint}`, "ok");
    } catch (error) {
      notice($("v-editor-notice"), error.message);
    }
  }

  async function deleteVendor(id) {
    if (!window.confirm(`删除商家 ${id}？会同时从目录和校区移除。`)) return;
    try {
      await api("/admin/vendors/delete", { method: "POST", body: { id } });
      await loadVendors();
      $("v-editor").classList.add("hidden");
      notice($("v-notice"), `已删除 ${id}。`, "ok");
    } catch (error) {
      notice($("v-editor-notice"), error.message);
    }
  }

  async function uploadVendorPhoto(file) {
    if (!file) return;
    const vendorId = $("v-id").value.trim() || suggestId($("v-kind").value);
    const response = await fetch(`${API}/admin/vendors/photo`, {
      method: "POST",
      headers: {
        "x-admin-token": state.adminToken,
        "x-vendor-id": vendorId,
        "x-file-name": encodeURIComponent(file.name || "photo"),
        "Content-Type": file.type || "application/octet-stream",
      },
      credentials: "same-origin",
      body: file,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "上传失败");
    $("v-image").value = data.photo.path;
    $("v-preview").src = data.photo.path;
    $("v-photo").value = "";
    const size = Math.round(data.photo.bytes / 1024);
    notice($("v-editor-notice"), data.photo.large
      ? `照片已保存为 ${data.photo.path}（${size}KB，偏大，建议压到 500KB 以内）。`
      : `照片已保存为 ${data.photo.path}（${size}KB）。`, data.photo.large ? "dev" : "ok");
  }

  $("login").addEventListener("click", async () => {
    try {
      const data = await api("/admin/login", { method: "POST", body: { passcode: $("passcode").value } });
      state.adminToken = data.token || "";
      try { if (state.adminToken) localStorage.setItem("te-admin-token", state.adminToken); } catch {}
      $("passcode").value = "";
      showDashboard();
    } catch (error) {
      const message = error.message === "后台口令尚未配置"
        ? "线上后台口令还没配置：请在 Qoder Sites 设置的 Secret 里填写 ADMIN_PASSCODE，再重新发布。本机调试请用 http://localhost:8787/admin 。"
        : error.message;
      notice($("login-notice"), message, error.message === "后台口令尚未配置" ? "dev" : "error");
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

  $("v-new").addEventListener("click", () => openEditor(null));
  $("v-export").addEventListener("click", exportVendors);
  $("v-import").addEventListener("click", () => $("v-backfill-file").click());
  $("v-backfill-file").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    previewBackfill(file).catch((error) => notice($("v-backfill-notice"), error.message));
  });
  $("v-backfill-apply").addEventListener("click", applyBackfill);
  $("v-backfill-cancel").addEventListener("click", resetBackfill);
  $("v-refresh").addEventListener("click", () => {
    loadVendors().catch((error) => notice($("v-notice"), error.message));
  });
  $("v-search").addEventListener("input", renderVendors);
  $("v-campus-filter").addEventListener("change", renderVendors);
  $("v-health-chips").addEventListener("click", (event) => {
    const button = event.target.closest("[data-health]");
    if (!button) return;
    vendors.health = button.dataset.health;
    renderHealth();
    renderVendors();
  });
  $("v-campus").addEventListener("change", () => syncChoices());
  $("v-save").addEventListener("click", saveVendor);
  $("v-cancel").addEventListener("click", () => $("v-editor").classList.add("hidden"));
  $("v-delete").addEventListener("click", () => {
    if (vendors.editing) deleteVendor(vendors.editing.id);
  });
  $("v-photo").addEventListener("change", (event) => {
    uploadVendorPhoto(event.target.files?.[0]).catch((error) => notice($("v-editor-notice"), error.message));
  });
  $("v-image").addEventListener("input", () => {
    const value = $("v-image").value.trim();
    if (value) $("v-preview").src = value;
    else $("v-preview").removeAttribute("src");
  });
  $("v-table").addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-vedit]");
    if (editButton) {
      const item = vendors.rows.find((row) => row.id === editButton.dataset.vedit);
      if (item) openEditor(item);
      return;
    }
    const deleteButton = event.target.closest("[data-vdel]");
    if (deleteButton) deleteVendor(deleteButton.dataset.vdel);
  });

  document.querySelectorAll(".tabs button").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll(".tabs button").forEach((item) => item.classList.toggle("active", item === button));
      for (const tab of ["vendors", "submissions", "campaigns", "audit"]) {
        $(`tab-${tab}`).classList.toggle("hidden", tab !== button.dataset.tab);
      }
      if (button.dataset.tab === "audit") loadAudit();
      if (button.dataset.tab === "vendors" && !vendors.loaded) {
        loadVendors().catch((error) => notice($("v-notice"), error.message));
      }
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

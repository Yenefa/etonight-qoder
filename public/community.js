(() => {
  const API = location.hostname.endsWith(".qoder.website") || location.hostname.endsWith(".qoder.zone")
    ? "/functions/v1/app/api"
    : "/api";
  const TOKEN_KEY = "te-user-token";
  const $ = (id) => document.getElementById(id);
  const state = {
    token: (() => { try { return localStorage.getItem(TOKEN_KEY) || ""; } catch { return ""; } })(),
    user: null,
    points: 0,
    campuses: [],
    files: [],
  };
  const esc = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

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
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401) setToken("");
      throw new Error(data.error || "操作失败，请稍后再试");
    }
    return data;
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
      render();
    }
  }

  function notice(element, message, type = "error") {
    element.textContent = message;
    element.className = `notice ${type}`;
    element.classList.remove("hidden");
  }

  function hideNotice(element) {
    element.classList.add("hidden");
  }

  function updateFacets() {
    const campus = state.campuses.find((item) => item.id === $("campus").value) || state.campuses[0];
    const region = $("region");
    const category = $("category");
    region.innerHTML = "";
    category.innerHTML = "";
    for (const name of campus?.regions || []) {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      region.append(option);
    }
    for (const item of campus?.categories || []) {
      const option = document.createElement("option");
      option.value = item.name;
      option.textContent = `${item.emoji} ${item.name}`;
      category.append(option);
    }
  }

  async function loadCampuses() {
    const data = await api("/campuses", { auth: false });
    state.campuses = Array.isArray(data.campuses) ? data.campuses : [];
    const select = $("campus");
    select.innerHTML = "";
    for (const campus of state.campuses) {
      const option = document.createElement("option");
      option.value = campus.id;
      option.textContent = campus.name;
      select.append(option);
    }
    const remembered = localStorage.getItem("te-campus");
    if (remembered && state.campuses.some((item) => item.id === remembered)) {
      select.value = remembered;
    } else if (state.campuses[0]) {
      select.value = state.campuses[0].id;
    }
    updateFacets();
  }

  async function loadMe() {
    if (!state.token) return;
    try {
      const data = await api("/auth/me");
      state.user = data.user;
      state.points = data.points;
      await renderMine();
    } catch {
      state.user = null;
    }
    render();
  }

  function render() {
    const loggedIn = Boolean(state.user);
    $("auth-card").classList.toggle("hidden", loggedIn);
    $("account-card").classList.toggle("hidden", !loggedIn);
    $("submit-card").classList.toggle("hidden", !loggedIn);
    $("mine-card").classList.toggle("hidden", !loggedIn);
    $("account-email").textContent = state.user?.email || "";
    $("points").textContent = String(state.points);
  }

  async function renderMine() {
    const data = await api("/my/submissions");
    const list = $("mine-list");
    list.innerHTML = "";
    if (!data.submissions.length) {
      list.innerHTML = '<p class="muted">还没有提交。上面表单可以交第一家。</p>';
      return;
    }
    for (const item of data.submissions) {
      const wrapper = document.createElement("div");
      wrapper.className = "submission";
      const status = { pending: "待审核", approved: "已通过", rejected: "已驳回", merged: "已合并", revoked: "已撤销" }[item.status] || item.status;
      wrapper.innerHTML = `
        <h3>${esc(item.name)} <span class="pill ${item.status === "approved" ? "ok" : item.status === "pending" ? "" : "bad"}">${esc(status)}</span></h3>
        <div class="meta">
          <span>${esc(item.region)} · ${esc(item.category)}</span>
          <span>${item.price ? `¥${item.price}/人` : "价格待补"}</span>
          <span>${new Date(item.created_at * 1000).toLocaleString("zh-CN")}</span>
        </div>
        ${item.duplicate_of ? `<p class="notice dev">疑似重复：${esc(item.duplicate_of)}（${esc(item.duplicate_reason || "待人工合并")}）</p>` : ""}
        ${item.review_note ? `<p class="muted">审核备注：${esc(item.review_note)}</p>` : ""}
        <div class="photo-grid">${item.photos.map((photo) => `<img src="${esc(photo.url)}" alt="" />`).join("")}</div>
      `;
      list.append(wrapper);
    }
  }

  function renderPhotoPreview() {
    const preview = $("photo-preview");
    preview.innerHTML = "";
    for (const file of state.files) {
      const url = URL.createObjectURL(file);
      const img = document.createElement("img");
      img.src = url;
      img.alt = file.name;
      preview.append(img);
    }
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.readAsDataURL(file);
    });
  }

  async function submit() {
    const noticeEl = $("submit-notice");
    hideNotice(noticeEl);
    if (!$("authorize").checked) return notice(noticeEl, "请确认照片授权。");
    if (!state.files.length || state.files.length > 3) return notice(noticeEl, "请上传 1–3 张照片。");
    const lat = Number($("lat").value);
    const lng = Number($("lng").value);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return notice(noticeEl, "请先获取定位或手动填写经纬度。");
    const button = $("submit");
    button.disabled = true;
    button.textContent = "上传照片…";
    try {
      const photoIds = [];
      const signedUpload = API.startsWith("/functions/");
      for (const file of state.files) {
        if (file.size > 1_500_000) throw new Error(`${file.name} 超过 1.5MB`);
        if (signedUpload) {
          // Sites: 8KB function body → sign, PUT the bytes, then complete.
          const sign = await api("/uploads", {
            method: "POST",
            body: { name: file.name, type: file.type, size: file.size },
          });
          const uploadUrl = sign.uploadUrl || sign.url || sign.signedUrl;
          if (!uploadUrl) throw new Error("上传地址不可用");
          const put = await fetch(uploadUrl, {
            method: "PUT",
            headers: sign.headers || {},
            body: file,
          });
          if (!put.ok) throw new Error("照片上传失败");
          const done = await api(`/uploads/${encodeURIComponent(sign.photoId)}/complete`, { method: "POST" });
          photoIds.push(done.photo.id);
        } else {
          const data = await fileToDataUrl(file);
          const result = await api("/uploads", {
            method: "POST",
            body: { name: file.name, type: file.type, data },
          });
          photoIds.push(result.photo.id);
        }
      }
      button.textContent = "提交中…";
      const result = await api("/submissions", {
        method: "POST",
        body: {
          campusId: $("campus").value,
          kind: $("kind").value,
          name: $("name").value.trim(),
          category: $("category").value,
          region: $("region").value,
          address: $("address").value.trim(),
          lat,
          lng,
          price: Number($("price").value) || 0,
          description: $("description").value.trim(),
          locationNote: $("location-note").value.trim(),
          hoursNote: $("hours-note").value.trim(),
          photoIds,
        },
      });
      notice(
        noticeEl,
        result.submission.duplicate_of
          ? `已提交，但疑似与 ${result.submission.duplicate_of} 重复，后台会人工合并。`
          : "已提交，等待后台审核。通过后 +50 贡献积分。",
        result.submission.duplicate_of ? "dev" : "ok",
      );
      state.files = [];
      $("photos").value = "";
      renderPhotoPreview();
      await loadMe();
    } catch (error) {
      notice(noticeEl, error.message);
    } finally {
      button.disabled = false;
      button.textContent = "提交审核";
    }
  }

  $("request-code").addEventListener("click", async () => {
    const noticeEl = $("auth-notice");
    hideNotice(noticeEl);
    try {
      const data = await api("/auth/request-code", {
        method: "POST",
        body: { email: $("email").value.trim() },
        auth: false,
      });
      $("auth-request").classList.add("hidden");
      $("auth-verify").classList.remove("hidden");
      if (data.devCode) {
        $("code").value = data.devCode;
        notice(noticeEl, `开发模式验证码：${data.devCode}（生产环境会改为邮件发送）`, "dev");
      } else {
        notice(noticeEl, "验证码已发送，请查收邮箱。", "ok");
      }
    } catch (error) {
      notice(noticeEl, error.message);
    }
  });

  $("resend-code").addEventListener("click", () => $("request-code").click());

  $("verify-code").addEventListener("click", async () => {
    const noticeEl = $("auth-notice");
    hideNotice(noticeEl);
    try {
      const data = await api("/auth/verify", {
        method: "POST",
        body: { email: $("email").value.trim(), code: $("code").value.trim() },
        auth: false,
      });
      setToken(data.token);
      state.user = data.user;
      state.points = data.points;
      $("auth-verify").classList.add("hidden");
      $("auth-request").classList.remove("hidden");
      render();
      await renderMine();
    } catch (error) {
      notice(noticeEl, error.message);
    }
  });

  $("logout").addEventListener("click", async () => {
    try { await api("/auth/logout", { method: "POST" }); } catch {}
    setToken("");
  });

  $("campus").addEventListener("change", () => {
    localStorage.setItem("te-campus", $("campus").value);
    updateFacets();
  });

  $("locate").addEventListener("click", () => {
    if (!navigator.geolocation) return alert("这台设备不支持定位，请手动填写经纬度。");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        $("lat").value = position.coords.latitude.toFixed(6);
        $("lng").value = position.coords.longitude.toFixed(6);
      },
      () => alert("定位失败，请允许定位或手动填写经纬度。"),
      { enableHighAccuracy: true, timeout: 10000 },
    );
  });

  $("photos").addEventListener("change", () => {
    state.files = Array.from($("photos").files || []).slice(0, 3);
    renderPhotoPreview();
  });

  $("submit").addEventListener("click", submit);

  loadCampuses()
    .then(() => loadMe())
    .catch((error) => notice($("auth-notice"), error.message));
})();

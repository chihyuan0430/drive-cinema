const state = {
  me: null,
  folders: [],
  recentVideos: [],
  currentFolder: null,
  currentFolderVideos: [],
  pendingUnlockFolder: null,
  privacyTargetFolder: null,
  activeVideo: null,
  searchQuery: "",
  spaceFilter: "all", // all | appDataFolder | drive
};

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------
function showToast(message, isError = false) {
  const container = $("toast-container");
  const el = document.createElement("div");
  el.className = `toast${isError ? " error" : ""}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body && !(options.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.detail || `請求失敗 (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function formatBytes(bytes) {
  if (!bytes) return "";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let val = Number(bytes);
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(i >= 2 ? 1 : 0)} ${units[i]}`;
}

function formatDuration(ms) {
  if (!ms) return "";
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Local watch progress storage
function getWatchProgressMap() {
  try {
    return JSON.parse(localStorage.getItem("dc_watch_progress") || "{}");
  } catch {
    return {};
  }
}

function saveWatchProgress(videoId, currentTime, duration) {
  if (!duration || duration < 10) return;
  const map = getWatchProgressMap();
  const ratio = currentTime / duration;
  if (ratio > 0.96) {
    delete map[videoId];
  } else {
    map[videoId] = { currentTime, duration, updatedAt: Date.now() };
  }
  localStorage.setItem("dc_watch_progress", JSON.stringify(map));
}

// ---------------------------------------------------------------------------
// Initialization & Auth
// ---------------------------------------------------------------------------
async function init() {
  bindEvents();
  const params = new URLSearchParams(window.location.search);
  if (params.get("auth_error")) {
    showToast(`Google 登入失敗：${params.get("auth_error")}`, true);
    history.replaceState({}, "", "/");
  }
  if (params.get("setup") === "1") {
    openModal("modal-setup");
    history.replaceState({}, "", "/");
  }

  try {
    state.me = await api("/api/me");
    $("setup-redirect-uri").textContent = state.me.redirectUri;
    if (!state.me.authenticated) {
      showLoginView();
    } else {
      await showAppView();
    }
  } catch (err) {
    showToast(err.message, true);
  }
}

function showLoginView() {
  $("login-view").classList.remove("hidden");
  $("app-view").classList.add("hidden");
  if (state.me && !state.me.googleConfigured) {
    $("login-config-hint").classList.remove("hidden");
  }
}

async function showAppView() {
  $("login-view").classList.add("hidden");
  $("app-view").classList.remove("hidden");

  const badge = $("mode-badge");
  if (state.me.mode === "demo") {
    badge.textContent = "展示模式";
    badge.classList.add("demo");
  } else {
    badge.textContent = "GOOGLE DRIVE";
    badge.classList.remove("demo");
  }
  $("user-name").textContent = state.me.user?.name || "";

  await refreshDashboard();
}

async function refreshDashboard() {
  try {
    const qParam = state.searchQuery ? `&q=${encodeURIComponent(state.searchQuery)}` : "";
    const [foldersRes, videosRes, meRes] = await Promise.all([
      api(`/api/folders?space=${encodeURIComponent(state.spaceFilter)}${qParam}`),
      api(`/api/videos/recent?space=${encodeURIComponent(state.spaceFilter)}${qParam}`),
      api("/api/me"),
    ]);
    state.folders = foldersRes.folders || [];
    state.recentVideos = videosRes.videos || [];
    state.me = meRes;

    $("btn-relock-all").classList.toggle("hidden", !state.me.unlockedCount);
    renderHero();
    renderFolders();
    renderContinueWatching();
    renderRecentVideos();
  } catch (err) {
    showToast(err.message, true);
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function renderHero() {
  const featured = state.recentVideos[0];
  if (!featured) {
    $("hero-title").textContent = "打造你的專屬雲端劇院";
    $("hero-meta").textContent = "Google Drive 串流";
    $("hero-desc").textContent = "建立資料夾、設定隱私或密碼鎖，拖曳影片即可立即線上播放。";
    $("hero-bg").style.backgroundImage = "linear-gradient(135deg, #2a0a0d 0%, #0d0d10 100%)";
    $("hero-play-btn").classList.add("hidden");
    return;
  }

  $("hero-play-btn").classList.remove("hidden");
  $("hero-title").textContent = featured.name.replace(/\.[^/.]+$/, "");
  const parts = [];
  if (featured.height) parts.push(`${featured.height}p HD`);
  if (featured.durationMillis) parts.push(formatDuration(featured.durationMillis));
  if (featured.size) parts.push(formatBytes(featured.size));
  $("hero-meta").textContent = parts.join(" • ") || "HD 線上串流";
  $("hero-desc").textContent = "支援分段串流即時拖曳進度條、記憶觀看位置，以及一鍵切換 Google 原生轉碼播放器。";
  $("hero-bg").style.backgroundImage = featured.thumbnailUrl
    ? `url("${featured.thumbnailUrl}")`
    : "linear-gradient(135deg, #350c10 0%, #101016 100%)";
  $("hero-play-btn").onclick = () => openPlayer(featured);
}

function renderPrivacyBadgeHtml(privacy) {
  if (privacy === "link") return `<span class="badge badge-link">🔗 連結可看</span>`;
  if (privacy === "shared") return `<span class="badge badge-link">👥 已分享</span>`;
  return `<span class="badge badge-private">🔒 僅限自己</span>`;
}

function renderFolders() {
  const grid = $("folders-grid");
  if (!state.folders.length) {
    grid.innerHTML = `<div class="muted-text">尚無資料夾，點上方「＋ 新增資料夾」開始建立。</div>`;
    return;
  }

  grid.innerHTML = state.folders
    .map((f) => {
      const lockBadge = f.hasPin
        ? f.isLocked
          ? `<span class="badge badge-locked">🛡️ 密碼已上鎖</span>`
          : `<span class="badge badge-unlocked">🔓 已解鎖</span>`
        : "";
      const spaceBadge =
        f.space === "appDataFolder"
          ? `<span class="badge badge-hidden-vault">👻 Drive App 隱形</span>`
          : renderPrivacyBadgeHtml(f.privacy);
      return `
        <div class="folder-card ${f.isLocked ? "locked" : ""}" data-folder-id="${escapeHtml(f.id)}">
          <div class="folder-card-top">
            <div class="folder-icon-wrap">${f.isLocked ? "🔐" : f.space === "appDataFolder" ? "👻" : "📁"}</div>
            <button class="icon-btn folder-settings-btn" data-folder-id="${escapeHtml(f.id)}" title="隱私與密碼鎖">⚙️</button>
          </div>
          <div class="folder-card-title">${escapeHtml(f.name)}</div>
          <div class="folder-badges">
            ${spaceBadge}
            ${lockBadge}
          </div>
        </div>
      `;
    })
    .join("");

  grid.querySelectorAll(".folder-card").forEach((card) => {
    card.addEventListener("click", (e) => {
      const fid = card.dataset.folderId;
      const folder = state.folders.find((x) => x.id === fid);
      if (!folder) return;
      if (e.target.closest(".folder-settings-btn")) {
        openPrivacyModal(folder);
        return;
      }
      openFolder(folder);
    });
  });
}

function createVideoCardHtml(video, progressMap) {
  const prog = progressMap[video.id];
  const pct = prog && prog.duration ? Math.min(100, Math.round((prog.currentTime / prog.duration) * 100)) : 0;
  const cleanName = video.name.replace(/\.[^/.]+$/, "");
  return `
    <div class="video-card" data-video-id="${escapeHtml(video.id)}">
      <div class="video-thumb">
        <button class="video-delete-btn" data-delete-video-id="${escapeHtml(video.id)}" title="直接刪除此影片">🗑️</button>
        ${
          video.thumbnailUrl
            ? `<img src="${escapeHtml(video.thumbnailUrl)}" alt="${escapeHtml(cleanName)}" loading="lazy" />`
            : `<div class="video-thumb-placeholder">🎬</div>`
        }
        <div class="video-play-overlay"><div class="play-circle">▶</div></div>
        ${video.durationMillis ? `<span class="duration-pill">${formatDuration(video.durationMillis)}</span>` : ""}
        ${pct > 2 ? `<div class="watch-progress-track"><div class="watch-progress-fill" style="width:${pct}%"></div></div>` : ""}
      </div>
      <div class="video-info">
        <div class="video-title" title="${escapeHtml(video.name)}">${escapeHtml(cleanName)}</div>
        <div class="video-meta">
          <span>${video.space === "appDataFolder" ? "👻 隱形空間" : video.height ? `${video.height}p` : "影片"}</span>
          <span>${formatBytes(video.size)}</span>
        </div>
      </div>
    </div>
  `;
}

function renderContinueWatching() {
  const progressMap = getWatchProgressMap();
  const list = state.recentVideos.filter((v) => progressMap[v.id] && progressMap[v.id].currentTime > 5);
  const section = $("continue-section");
  if (!list.length) {
    section.classList.add("hidden");
    return;
  }
  section.classList.remove("hidden");
  const grid = $("continue-grid");
  grid.innerHTML = list.map((v) => createVideoCardHtml(v, progressMap)).join("");
  bindVideoCards(grid, list);
}

function renderRecentVideos() {
  const grid = $("recent-videos-grid");
  const progressMap = getWatchProgressMap();
  if (!state.recentVideos.length) {
    grid.innerHTML = `<div class="muted-text">目前沒有可顯示的影片，點進任一資料夾即可拖曳上傳影片。</div>`;
    return;
  }
  grid.innerHTML = state.recentVideos.map((v) => createVideoCardHtml(v, progressMap)).join("");
  bindVideoCards(grid, state.recentVideos);
}

function bindVideoCards(container, videoList) {
  container.querySelectorAll(".video-card").forEach((card) => {
    card.addEventListener("click", async (e) => {
      const vid = videoList.find((v) => v.id === card.dataset.videoId);
      if (!vid) return;
      if (e.target.closest(".video-delete-btn")) {
        e.stopPropagation();
        const actionLabel = vid.space === "appDataFolder" ? "永久刪除" : "移至垃圾桶";
        if (!confirm(`確定要將「${vid.name}」${actionLabel}嗎？`)) return;
        try {
          await api(`/api/videos/${encodeURIComponent(vid.id)}?space=${encodeURIComponent(vid.space || "drive")}`, {
            method: "DELETE",
          });
          showToast(`已刪除「${vid.name}」`);
          if (state.currentFolder) {
            const res = await api(
              `/api/folders/${encodeURIComponent(state.currentFolder.id)}/videos?space=${encodeURIComponent(state.currentFolder.space || "drive")}`
            );
            state.currentFolderVideos = res.videos || [];
            showFolderDetailView();
          } else {
            await refreshDashboard();
          }
        } catch (err) {
          showToast(err.message, true);
        }
        return;
      }
      openPlayer(vid);
    });
  });
}

// ---------------------------------------------------------------------------
// Folder Navigation & PIN Unlock
// ---------------------------------------------------------------------------
async function openFolder(folder) {
  if (folder.isLocked) {
    state.pendingUnlockFolder = folder;
    $("unlock-folder-name").textContent = folder.name;
    const hintEl = $("unlock-pin-hint");
    if (folder.pinHint) {
      hintEl.textContent = `提示：${folder.pinHint}`;
      hintEl.classList.remove("hidden");
    } else {
      hintEl.classList.add("hidden");
    }
    $("unlock-pin-input").value = "";
    $("unlock-error").classList.add("hidden");
    openModal("modal-unlock");
    setTimeout(() => $("unlock-pin-input").focus(), 60);
    return;
  }

  try {
    const res = await api(
      `/api/folders/${encodeURIComponent(folder.id)}/videos?space=${encodeURIComponent(folder.space || "drive")}`
    );
    state.currentFolder = folder;
    state.currentFolderVideos = res.videos || [];
    showFolderDetailView();
  } catch (err) {
    if (err.status === 423) {
      folder.isLocked = true;
      openFolder(folder);
      return;
    }
    showToast(err.message, true);
  }
}

function showFolderDetailView() {
  const folder = state.currentFolder;
  $("hero-section").classList.add("hidden");
  $("home-sections").classList.add("hidden");
  $("folder-detail-view").classList.remove("hidden");
  $("nav-home").classList.remove("active");
  $("nav-folders").classList.add("active");

  $("current-folder-name").textContent = folder.name;
  const badgeHtml =
    folder.space === "appDataFolder"
      ? `<span class="badge badge-hidden-vault">👻 Drive App 隱形</span>`
      : renderPrivacyBadgeHtml(folder.privacy);
  $("current-folder-privacy-badge").outerHTML = badgeHtml.replace(
    "<span ",
    '<span id="current-folder-privacy-badge" '
  );

  const lockBadge = $("current-folder-lock-badge");
  const relockBtn = $("btn-folder-relock");
  if (folder.hasPin) {
    lockBadge.className = "badge badge-unlocked";
    lockBadge.textContent = "🔓 私密已解鎖";
    lockBadge.classList.remove("hidden");
    relockBtn.classList.remove("hidden");
  } else {
    lockBadge.classList.add("hidden");
    relockBtn.classList.add("hidden");
  }

  const grid = $("folder-videos-grid");
  const empty = $("folder-empty-state");
  const progressMap = getWatchProgressMap();
  if (!state.currentFolderVideos.length) {
    grid.innerHTML = "";
    empty.classList.remove("hidden");
  } else {
    empty.classList.add("hidden");
    grid.innerHTML = state.currentFolderVideos.map((v) => createVideoCardHtml(v, progressMap)).join("");
    bindVideoCards(grid, state.currentFolderVideos);
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function backToHome() {
  state.currentFolder = null;
  $("folder-detail-view").classList.add("hidden");
  $("hero-section").classList.remove("hidden");
  $("home-sections").classList.remove("hidden");
  $("nav-home").classList.add("active");
  $("nav-folders").classList.remove("active");
  refreshDashboard();
}

// ---------------------------------------------------------------------------
// Privacy & PIN Lock Modal
// ---------------------------------------------------------------------------
async function openPrivacyModal(folder) {
  state.privacyTargetFolder = folder;
  $("privacy-folder-name").textContent = folder.name;
  const isHiddenVault = folder.space === "appDataFolder";
  $("hidden-vault-privacy-notice").classList.toggle("hidden", !isHiddenVault);
  $("drive-privacy-controls").classList.toggle("hidden", isHiddenVault);
  switchModalTab(isHiddenVault ? "tab-pin-lock" : "tab-drive-privacy");
  openModal("modal-privacy");

  // Load Drive permissions only for normal Drive folders
  if (!isHiddenVault) {
    try {
      const data = await api(`/api/folders/${encodeURIComponent(folder.id)}/permissions`);
      renderPermissionsUI(data);
    } catch (err) {
      showToast(err.message, true);
    }
  }

  // Setup PIN lock tab
  const banner = $("pin-status-banner");
  const currentPinGroup = $("current-pin-group");
  const removeBtn = $("btn-remove-pin");
  $("lock-current-pin").value = "";
  $("lock-new-pin").value = "";
  $("lock-pin-hint").value = folder.pinHint || "";
  $("lock-form-error").classList.add("hidden");

  if (folder.hasPin) {
    banner.className = "status-banner locked";
    banner.textContent = "🛡️ 此資料夾目前已啟用網頁密碼鎖";
    currentPinGroup.classList.remove("hidden");
    removeBtn.classList.remove("hidden");
  } else {
    banner.className = "status-banner";
    banner.textContent = "尚未設定網頁密碼鎖（任何人使用此瀏覽器都可直接開啟）";
    currentPinGroup.classList.add("hidden");
    removeBtn.classList.add("hidden");
  }
}

function renderPermissionsUI(data) {
  const isLink = data.privacy === "link";
  document.querySelector(`input[name="privacyMode"][value="${isLink ? "link" : "private"}"]`).checked = true;
  const linkBox = $("share-link-box");
  if (isLink && data.webViewLink) {
    $("share-link-input").value = data.webViewLink;
    linkBox.classList.remove("hidden");
  } else {
    linkBox.classList.add("hidden");
  }

  const list = $("permissions-list");
  const perms = data.permissions || [];
  list.innerHTML = perms
    .map((p) => {
      const label = p.emailAddress || p.displayName || (p.type === "anyone" ? "知道連結的任何人" : p.type);
      const roleMap = { owner: "擁有者", writer: "編輯者", reader: "檢視者" };
      const canRemove = p.role !== "owner";
      return `
        <div class="perm-row">
          <div>
            <strong>${escapeHtml(label)}</strong>
            <span class="muted-text">（${roleMap[p.role] || p.role}）</span>
          </div>
          ${canRemove ? `<button class="btn btn-danger-ghost btn-sm perm-remove-btn" data-perm-id="${escapeHtml(p.id)}">移除</button>` : ""}
        </div>
      `;
    })
    .join("");

  list.querySelectorAll(".perm-remove-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        const updated = await api(
          `/api/folders/${encodeURIComponent(state.privacyTargetFolder.id)}/permissions/${encodeURIComponent(btn.dataset.permId)}`,
          { method: "DELETE" }
        );
        renderPermissionsUI(updated);
        state.privacyTargetFolder.privacy = updated.privacy;
        await refreshDashboard();
        if (state.currentFolder?.id === state.privacyTargetFolder.id) {
          state.currentFolder.privacy = updated.privacy;
          showFolderDetailView();
        }
        showToast("已移除存取權限");
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Drag & Drop + Chunked Upload Queue
// ---------------------------------------------------------------------------
function uploadFiles(fileList) {
  const files = Array.from(fileList).filter((f) => f.type.startsWith("video/") || /\.(mp4|mov|mkv|webm|avi|m4v)$/i.test(f.name));
  if (!files.length) {
    showToast("請選擇影片檔案（MP4、MOV、WebM、MKV 等）", true);
    return;
  }

  let targetFolder = state.currentFolder;
  if (!targetFolder) {
    targetFolder = state.folders.find((f) => !f.isLocked);
    if (!targetFolder) {
      showToast("請先建立或解鎖一個資料夾再上傳影片", true);
      return;
    }
  }

  $("upload-drawer").classList.remove("hidden");
  files.forEach((file) => uploadSingleFile(targetFolder.id, targetFolder.space || "drive", file));
}

function uploadSingleFile(folderId, folderSpace, file) {
  const listEl = $("upload-list");
  const itemEl = document.createElement("div");
  itemEl.className = "upload-item";
  itemEl.innerHTML = `
    <div class="upload-item-top">
      <span class="upload-item-name">${escapeHtml(file.name)}</span>
      <span class="upload-pct">0%</span>
    </div>
    <div class="progress-bar"><div class="progress-bar-fill" style="width:0%"></div></div>
  `;
  listEl.prepend(itemEl);

  const pctEl = itemEl.querySelector(".upload-pct");
  const fillEl = itemEl.querySelector(".progress-bar-fill");

  const formData = new FormData();
  formData.append("file", file);

  const xhr = new XMLHttpRequest();
  xhr.open("POST", `/api/folders/${encodeURIComponent(folderId)}/upload?space=${encodeURIComponent(folderSpace)}`, true);
  xhr.withCredentials = true;

  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) {
      const pct = Math.round((e.loaded / e.total) * 100);
      pctEl.textContent = pct >= 100 ? "寫入雲端中..." : `${pct}%`;
      fillEl.style.width = `${pct}%`;
    }
  };

  xhr.onload = async () => {
    if (xhr.status >= 200 && xhr.status < 300) {
      pctEl.textContent = "完成 ✓";
      fillEl.style.width = "100%";
      fillEl.classList.add("done");
      showToast(`已上傳「${file.name}」`);
      if (state.currentFolder?.id === folderId) {
        const res = await api(
          `/api/folders/${encodeURIComponent(folderId)}/videos?space=${encodeURIComponent(folderSpace)}`
        );
        state.currentFolderVideos = res.videos || [];
        showFolderDetailView();
      } else {
        await refreshDashboard();
      }
    } else {
      pctEl.textContent = "失敗";
      showToast(`上傳失敗：${file.name}`, true);
    }
  };

  xhr.onerror = () => {
    pctEl.textContent = "錯誤";
    showToast(`網路錯誤，上傳失敗：${file.name}`, true);
  };

  xhr.send(formData);
}

// ---------------------------------------------------------------------------
// Theater Video Player
// ---------------------------------------------------------------------------
function openPlayer(video) {
  state.activeVideo = video;
  $("player-title").textContent = video.name;
  $("modal-player").classList.remove("hidden");
  document.body.style.overflow = "hidden";

  // Show/hide embed toggle if in demo mode (no Google Drive embedUrl)
  $("btn-mode-embed").classList.toggle("hidden", !video.embedUrl);
  setPlayerMode("stream");
}

function setPlayerMode(mode) {
  const video = state.activeVideo;
  if (!video) return;

  const videoEl = $("video-element");
  const html5Wrap = $("html5-player-wrap");
  const embedFrame = $("embed-player-frame");
  const btnStream = $("btn-mode-stream");
  const btnEmbed = $("btn-mode-embed");

  if (mode === "embed" && video.embedUrl) {
    videoEl.pause();
    html5Wrap.classList.add("hidden");
    embedFrame.classList.remove("hidden");
    embedFrame.src = video.embedUrl;
    btnStream.classList.remove("active");
    btnEmbed.classList.add("active");
    return;
  }

  embedFrame.src = "";
  embedFrame.classList.add("hidden");
  html5Wrap.classList.remove("hidden");
  btnStream.classList.add("active");
  btnEmbed.classList.remove("active");

  videoEl.src = video.streamUrl;
  videoEl.playbackRate = Number($("speed-select").value) || 1;

  const saved = getWatchProgressMap()[video.id];
  const notice = $("resume-notice");
  if (saved && saved.currentTime > 5) {
    videoEl.onloadedmetadata = () => {
      videoEl.currentTime = saved.currentTime;
      notice.textContent = `已接續上次進度 (${formatDuration(saved.currentTime * 1000)})`;
      notice.classList.remove("hidden");
      setTimeout(() => notice.classList.add("hidden"), 4000);
    };
  } else {
    videoEl.onloadedmetadata = null;
    notice.classList.add("hidden");
  }

  videoEl.play().catch(() => {});
}

function closePlayer() {
  const videoEl = $("video-element");
  if (state.activeVideo && videoEl.duration) {
    saveWatchProgress(state.activeVideo.id, videoEl.currentTime, videoEl.duration);
  }
  videoEl.pause();
  videoEl.removeAttribute("src");
  videoEl.load();
  $("embed-player-frame").src = "";
  $("modal-player").classList.add("hidden");
  document.body.style.overflow = "";
  state.activeVideo = null;
  if (state.currentFolder) {
    showFolderDetailView();
  } else {
    renderContinueWatching();
    renderRecentVideos();
  }
}

// ---------------------------------------------------------------------------
// Modal Helpers & Events
// ---------------------------------------------------------------------------
function openModal(id) {
  $(id).classList.remove("hidden");
}

function closeModal(id) {
  $(id).classList.add("hidden");
}

function switchModalTab(tabId) {
  document.querySelectorAll("#modal-privacy .tab-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tabId);
  });
  document.querySelectorAll("#modal-privacy .tab-pane").forEach((p) => {
    p.classList.toggle("hidden", p.id !== tabId);
    p.classList.toggle("active", p.id === tabId);
  });
}

function bindEvents() {
  // Navbar scroll effect
  window.addEventListener("scroll", () => {
    $("navbar").classList.toggle("scrolled", window.scrollY > 24);
  });

  // Login buttons
  $("btn-google-login").addEventListener("click", () => {
    if (state.me && !state.me.googleConfigured) {
      openModal("modal-setup");
    } else {
      window.location.href = "/auth/login";
    }
  });
  $("btn-demo-login").addEventListener("click", async () => {
    await api("/auth/demo", { method: "POST" });
    state.me = await api("/api/me");
    await showAppView();
    showToast("已進入展示模式（私密資料夾示範密碼：1234）");
  });
  $("btn-open-setup-top").addEventListener("click", () => openModal("modal-setup"));
  $("btn-logout").addEventListener("click", async () => {
    await api("/auth/logout", { method: "POST" });
    state.currentFolder = null;
    state.me = await api("/api/me");
    showLoginView();
  });

  // Navigation
  $("nav-logo").addEventListener("click", backToHome);
  $("nav-home").addEventListener("click", backToHome);
  $("nav-folders").addEventListener("click", () => {
    backToHome();
    setTimeout(() => $("folders-grid").scrollIntoView({ behavior: "smooth" }), 80);
  });
  $("btn-back-home").addEventListener("click", backToHome);

  // Search debounce
  let searchTimer;
  $("search-input").addEventListener("input", (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.searchQuery = e.target.value.trim();
      refreshDashboard();
    }, 280);
  });

  // Space filter tabs
  document.querySelectorAll("#space-tabs .space-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.spaceFilter = btn.dataset.space;
      document.querySelectorAll("#space-tabs .space-tab").forEach((b) => {
        b.classList.toggle("active", b.dataset.space === state.spaceFilter);
      });
      refreshDashboard();
    });
  });

  // Create folder
  const openCreateModal = () => {
    $("form-create-folder").reset();
    $("new-folder-pin-fields").classList.add("hidden");
    $("new-folder-privacy-group").classList.add("hidden");
    openModal("modal-create-folder");
    setTimeout(() => $("new-folder-name").focus(), 50);
  };
  $("btn-new-folder").addEventListener("click", openCreateModal);
  $("btn-new-folder-inline").addEventListener("click", openCreateModal);

  document.querySelectorAll('input[name="newFolderSpace"]').forEach((r) => {
    r.addEventListener("change", (e) => {
      $("new-folder-privacy-group").classList.toggle("hidden", e.target.value === "appDataFolder");
    });
  });

  $("new-folder-enable-pin").addEventListener("change", (e) => {
    $("new-folder-pin-fields").classList.toggle("hidden", !e.target.checked);
  });

  $("form-create-folder").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("new-folder-name").value.trim();
    const space = document.querySelector('input[name="newFolderSpace"]:checked').value;
    const privacy = space === "appDataFolder" ? "private" : document.querySelector('input[name="newFolderPrivacy"]:checked').value;
    const enablePin = $("new-folder-enable-pin").checked;
    const pin = enablePin ? $("new-folder-pin").value.trim() : null;
    const pinHint = enablePin ? $("new-folder-pin-hint").value.trim() : "";

    if (enablePin && (!pin || pin.length < 4)) {
      showToast("私密密碼至少需要 4 個字元", true);
      return;
    }
    try {
      const res = await api("/api/folders", {
        method: "POST",
        body: JSON.stringify({ name, space, privacy, pin, pinHint }),
      });
      closeModal("modal-create-folder");
      showToast(`已建立${space === "appDataFolder" ? "隱形" : ""}資料夾「${res.folder.name}」`);
      await refreshDashboard();
      openFolder(res.folder);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Unlock folder
  $("form-unlock").addEventListener("submit", async (e) => {
    e.preventDefault();
    const folder = state.pendingUnlockFolder;
    if (!folder) return;
    try {
      await api(`/api/folders/${encodeURIComponent(folder.id)}/unlock`, {
        method: "POST",
        body: JSON.stringify({ pin: $("unlock-pin-input").value }),
      });
      closeModal("modal-unlock");
      folder.isLocked = false;
      $("btn-relock-all").classList.remove("hidden");
      showToast(`已解鎖「${folder.name}」`);
      await openFolder(folder);
    } catch (err) {
      const errEl = $("unlock-error");
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
      $("unlock-pin-input").select();
    }
  });

  // Relock buttons
  $("btn-relock-all").addEventListener("click", async () => {
    await api("/api/folders/relock-all", { method: "POST" });
    showToast("已重新鎖定所有私密資料夾");
    backToHome();
  });

  $("btn-folder-relock").addEventListener("click", async () => {
    if (!state.currentFolder) return;
    await api(`/api/folders/${encodeURIComponent(state.currentFolder.id)}/relock`, { method: "POST" });
    showToast(`已重新鎖定「${state.currentFolder.name}」`);
    backToHome();
  });

  // Folder detail actions
  $("btn-folder-privacy").addEventListener("click", () => {
    if (state.currentFolder) openPrivacyModal(state.currentFolder);
  });

  $("btn-folder-delete").addEventListener("click", async () => {
    if (!state.currentFolder) return;
    const actionLabel = state.currentFolder.space === "appDataFolder" ? "永久刪除" : "移至垃圾桶";
    if (!confirm(`確定要將資料夾「${state.currentFolder.name}」${actionLabel}嗎？`)) return;
    try {
      await api(
        `/api/folders/${encodeURIComponent(state.currentFolder.id)}?space=${encodeURIComponent(state.currentFolder.space || "drive")}`,
        { method: "DELETE" }
      );
      showToast(`已刪除資料夾「${state.currentFolder.name}」`);
      backToHome();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Privacy modal tabs & actions
  document.querySelectorAll("#modal-privacy .tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchModalTab(btn.dataset.tab));
  });

  document.querySelectorAll('input[name="privacyMode"]').forEach((radio) => {
    radio.addEventListener("change", async (e) => {
      if (!state.privacyTargetFolder) return;
      try {
        const updated = await api(`/api/folders/${encodeURIComponent(state.privacyTargetFolder.id)}/privacy`, {
          method: "PATCH",
          body: JSON.stringify({ mode: e.target.value }),
        });
        renderPermissionsUI(updated);
        state.privacyTargetFolder.privacy = updated.privacy;
        if (state.currentFolder?.id === state.privacyTargetFolder.id) {
          state.currentFolder.privacy = updated.privacy;
          showFolderDetailView();
        }
        await refreshDashboard();
        showToast(e.target.value === "link" ? "已開啟連結檢視權限" : "已設為僅限自己／受邀者");
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  $("btn-copy-link").addEventListener("click", () => {
    navigator.clipboard.writeText($("share-link-input").value);
    showToast("已複製雲端分享連結");
  });

  $("btn-add-share").addEventListener("click", async () => {
    const email = $("share-email-input").value.trim();
    const role = $("share-role-select").value;
    if (!email) return;
    try {
      const updated = await api(`/api/folders/${encodeURIComponent(state.privacyTargetFolder.id)}/privacy`, {
        method: "PATCH",
        body: JSON.stringify({ mode: "share_email", email, role }),
      });
      $("share-email-input").value = "";
      renderPermissionsUI(updated);
      showToast(`已分享給 ${email}`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Save / remove PIN lock
  $("form-pin-lock").addEventListener("submit", async (e) => {
    e.preventDefault();
    const folder = state.privacyTargetFolder;
    const currentPin = $("lock-current-pin").value.trim();
    const newPin = $("lock-new-pin").value.trim();
    const hint = $("lock-pin-hint").value.trim();
    const errEl = $("lock-form-error");
    errEl.classList.add("hidden");

    if (!newPin || newPin.length < 4) {
      errEl.textContent = "新密碼至少需要 4 個字元";
      errEl.classList.remove("hidden");
      return;
    }
    try {
      await api(`/api/folders/${encodeURIComponent(folder.id)}/lock`, {
        method: "POST",
        body: JSON.stringify({ pin: newPin, currentPin, hint }),
      });
      folder.hasPin = true;
      folder.isLocked = false;
      folder.pinHint = hint;
      closeModal("modal-privacy");
      showToast(`已為「${folder.name}」設定密碼鎖`);
      if (state.currentFolder?.id === folder.id) {
        state.currentFolder = folder;
        showFolderDetailView();
      }
      await refreshDashboard();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    }
  });

  $("btn-remove-pin").addEventListener("click", async () => {
    const folder = state.privacyTargetFolder;
    const currentPin = $("lock-current-pin").value.trim();
    const errEl = $("lock-form-error");
    errEl.classList.add("hidden");
    try {
      await api(`/api/folders/${encodeURIComponent(folder.id)}/lock`, {
        method: "POST",
        body: JSON.stringify({ pin: "", currentPin }),
      });
      folder.hasPin = false;
      folder.isLocked = false;
      closeModal("modal-privacy");
      showToast(`已解除「${folder.name}」的密碼鎖`);
      if (state.currentFolder?.id === folder.id) {
        state.currentFolder = folder;
        showFolderDetailView();
      }
      await refreshDashboard();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    }
  });

  // Upload triggers & Drag-and-Drop
  $("hero-upload-btn").addEventListener("click", () => {
    const firstUnlocked = state.folders.find((f) => !f.isLocked);
    if (firstUnlocked) {
      openFolder(firstUnlocked).then(() => $("file-upload-input").click());
    } else {
      openCreateModal();
    }
  });

  $("file-upload-input").addEventListener("change", (e) => {
    if (e.target.files?.length) uploadFiles(e.target.files);
    e.target.value = "";
  });

  $("inline-dropzone").addEventListener("click", () => $("file-upload-input").click());
  $("btn-close-upload-drawer").addEventListener("click", () => $("upload-drawer").classList.add("hidden"));

  let dragCounter = 0;
  window.addEventListener("dragenter", (e) => {
    if (!state.me?.authenticated) return;
    if (e.dataTransfer?.types?.includes("Files")) {
      dragCounter++;
      $("drag-target-hint").textContent = state.currentFolder
        ? `將上傳至資料夾「${state.currentFolder.name}」`
        : "將上傳至第一個已解鎖的資料夾";
      $("drag-overlay").classList.remove("hidden");
    }
  });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("dragleave", () => {
    dragCounter = Math.max(0, dragCounter - 1);
    if (dragCounter === 0) $("drag-overlay").classList.add("hidden");
  });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    dragCounter = 0;
    $("drag-overlay").classList.add("hidden");
    if (state.me?.authenticated && e.dataTransfer?.files?.length) {
      uploadFiles(e.dataTransfer.files);
    }
  });

  // Video player controls & shortcuts
  $("btn-close-player").addEventListener("click", closePlayer);
  $("btn-mode-stream").addEventListener("click", () => setPlayerMode("stream"));
  $("btn-mode-embed").addEventListener("click", () => setPlayerMode("embed"));
  $("btn-skip-back").addEventListener("click", () => {
    $("video-element").currentTime = Math.max(0, $("video-element").currentTime - 10);
  });
  $("btn-skip-fwd").addEventListener("click", () => {
    const v = $("video-element");
    v.currentTime = Math.min(v.duration || v.currentTime + 10, v.currentTime + 10);
  });
  $("speed-select").addEventListener("change", (e) => {
    $("video-element").playbackRate = Number(e.target.value);
  });
  $("btn-pip").addEventListener("click", async () => {
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await $("video-element").requestPictureInPicture();
      }
    } catch {
      showToast("目前瀏覽器不支援子母畫面", true);
    }
  });
  $("btn-delete-video").addEventListener("click", async () => {
    if (!state.activeVideo) return;
    const vid = state.activeVideo;
    const actionLabel = vid.space === "appDataFolder" ? "永久刪除" : "移至垃圾桶";
    if (!confirm(`確定要將「${vid.name}」${actionLabel}嗎？`)) return;
    try {
      await api(`/api/videos/${encodeURIComponent(vid.id)}?space=${encodeURIComponent(vid.space || "drive")}`, {
        method: "DELETE",
      });
      showToast(`已刪除「${vid.name}」`);
      closePlayer();
      if (state.currentFolder) {
        const res = await api(
          `/api/folders/${encodeURIComponent(state.currentFolder.id)}/videos?space=${encodeURIComponent(state.currentFolder.space || "drive")}`
        );
        state.currentFolderVideos = res.videos || [];
        showFolderDetailView();
      } else {
        await refreshDashboard();
      }
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Periodically save playback progress
  setInterval(() => {
    const v = $("video-element");
    if (state.activeVideo && !v.paused && v.duration) {
      saveWatchProgress(state.activeVideo.id, v.currentTime, v.duration);
    }
  }, 2500);

  // Keyboard shortcuts inside player
  window.addEventListener("keydown", (e) => {
    if ($("modal-player").classList.contains("hidden")) return;
    const v = $("video-element");
    if (e.key === "Escape") closePlayer();
    if (e.code === "Space" && document.activeElement.tagName !== "BUTTON") {
      e.preventDefault();
      v.paused ? v.play() : v.pause();
    }
    if (e.key === "ArrowLeft") v.currentTime = Math.max(0, v.currentTime - 10);
    if (e.key === "ArrowRight") v.currentTime = Math.min(v.duration || v.currentTime + 10, v.currentTime + 10);
  });

  // Generic modal close buttons & copy redirect URI
  document.querySelectorAll(".modal-close").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.dataset.close));
  });
  $("btn-copy-redirect").addEventListener("click", () => {
    navigator.clipboard.writeText($("setup-redirect-uri").textContent);
    showToast("已複製回呼網址");
  });
}

init();

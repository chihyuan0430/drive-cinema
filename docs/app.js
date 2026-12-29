const GOOGLE_DRIVE_API = "https://www.googleapis.com/drive/v3";
const GOOGLE_UPLOAD_API = "https://www.googleapis.com/upload/drive/v3/files";
const GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo";
const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/drive",
  "https://www.googleapis.com/auth/drive.appdata",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
].join(" ");

const STORAGE_KEYS = {
  clientId: "dc_google_client_id",
  demoVault: "dc_demo_vault",
  watchProgress: "dc_watch_progress",
};

const state = {
  mode: null, // "google" | "demo"
  accessToken: null,
  tokenClient: null,
  user: null,
  folders: [],
  recentVideos: [],
  currentFolder: null,
  currentFolderVideos: [],
  pendingUnlockFolder: null,
  privacyTargetFolder: null,
  activeVideo: null,
  activeVideoObjectUrl: null,
  searchQuery: "",
  spaceFilter: "all",
  unlockedFolders: new Set(),
  vault: {},
  cloudVaultFileId: null,
  thumbCache: new Map(),
};

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// Demo Dataset (works 100% offline/client-side for immediate testing)
// ---------------------------------------------------------------------------
const DEMO_STATE = {
  folders: [
    {
      id: "demo-private",
      name: "隱形私人劇院（Drive App 看不到）",
      space: "appDataFolder",
      modifiedTime: "2026-12-28T09:10:00Z",
      privacy: "private",
      webViewLink: "",
      permissions: [{ id: "owner", type: "user", role: "owner", displayName: "你（僅限本網頁存取）" }],
    },
    {
      id: "demo-hidden-2",
      name: "我的專屬收藏（隱形空間）",
      space: "appDataFolder",
      modifiedTime: "2026-12-28T08:00:00Z",
      privacy: "private",
      webViewLink: "",
      permissions: [{ id: "owner", type: "user", role: "owner", displayName: "你（僅限本網頁存取）" }],
    },
    {
      id: "demo-cinema",
      name: "精選電影與短片",
      space: "drive",
      modifiedTime: "2026-12-27T14:20:00Z",
      privacy: "private",
      webViewLink: "https://drive.google.com/drive/folders/demo-cinema",
      permissions: [{ id: "owner", type: "user", role: "owner", displayName: "你（擁有者）" }],
    },
    {
      id: "demo-travel",
      name: "旅遊紀錄 Vlog",
      space: "drive",
      modifiedTime: "2026-12-25T18:45:00Z",
      privacy: "link",
      webViewLink: "https://drive.google.com/drive/folders/demo-travel",
      permissions: [
        { id: "owner", type: "user", role: "owner", displayName: "你（擁有者）" },
        { id: "anyone", type: "anyone", role: "reader", displayName: "知道連結的任何人" },
      ],
    },
  ],
  videos: [
    {
      id: "demo-vid-1",
      folderId: "demo-cinema",
      space: "drive",
      name: "Big Buck Bunny (1080p 劇院示範).mp4",
      mimeType: "video/mp4",
      size: 158008374,
      durationMillis: 596000,
      height: 1080,
      thumbnailUrl: "https://storage.googleapis.com/gtv-videos-bucket/sample/images/BigBuckBunny.jpg",
      directUrl: "https://storage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4",
    },
    {
      id: "demo-vid-2",
      folderId: "demo-hidden-2",
      space: "appDataFolder",
      name: "Tears of Steel 隱形收藏.mp4",
      mimeType: "video/mp4",
      size: 185402112,
      durationMillis: 734000,
      height: 800,
      thumbnailUrl: "https://storage.googleapis.com/gtv-videos-bucket/sample/images/TearsOfSteel.jpg",
      directUrl: "https://storage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4",
    },
    {
      id: "demo-vid-3",
      folderId: "demo-travel",
      space: "drive",
      name: "For Bigger Escapes 公路旅行.mp4",
      mimeType: "video/mp4",
      size: 2299653,
      durationMillis: 15000,
      height: 720,
      thumbnailUrl: "https://storage.googleapis.com/gtv-videos-bucket/sample/images/ForBiggerEscapes.jpg",
      directUrl: "https://storage.googleapis.com/gtv-videos-bucket/sample/ForBiggerEscapes.mp4",
    },
    {
      id: "demo-vid-5",
      folderId: "demo-private",
      space: "appDataFolder",
      name: "Sintel 典藏版（隱形＋密碼鎖）.mp4",
      mimeType: "video/mp4",
      size: 129241752,
      durationMillis: 888000,
      height: 544,
      thumbnailUrl: "https://storage.googleapis.com/gtv-videos-bucket/sample/images/Sintel.jpg",
      directUrl: "https://storage.googleapis.com/gtv-videos-bucket/sample/Sintel.mp4",
    },
  ],
};

// ---------------------------------------------------------------------------
// Crypto (Web Crypto PBKDF2-SHA256) & Utilities
// ---------------------------------------------------------------------------
function showToast(message, isError = false) {
  const container = $("toast-container");
  const el = document.createElement("div");
  el.className = `toast${isError ? " error" : ""}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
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

function bufToHex(buf) {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function hashPin(pin, saltHex = null) {
  const enc = new TextEncoder();
  if (!saltHex) {
    const saltBytes = crypto.getRandomValues(new Uint8Array(16));
    saltHex = bufToHex(saltBytes);
  }
  const keyMat = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode(saltHex), iterations: 100000, hash: "SHA-256" },
    keyMat,
    256
  );
  return { salt: saltHex, hash: bufToHex(bits) };
}

async function verifyPin(pin, saltHex, expectedHex) {
  const { hash } = await hashPin(pin, saltHex);
  return hash === expectedHex;
}

function getWatchProgressMap() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.watchProgress) || "{}");
  } catch {
    return {};
  }
}

function saveWatchProgress(videoId, currentTime, duration) {
  if (!duration || duration < 10) return;
  const map = getWatchProgressMap();
  if (currentTime / duration > 0.96) delete map[videoId];
  else map[videoId] = { currentTime, duration, updatedAt: Date.now() };
  localStorage.setItem(STORAGE_KEYS.watchProgress, JSON.stringify(map));
}

function getClientId() {
  return (localStorage.getItem(STORAGE_KEYS.clientId) || "").trim();
}

function updateMagicLinkUI() {
  const cid = getClientId();
  const box = $("magic-link-box");
  if (!cid) {
    box.classList.add("hidden");
    return;
  }
  const baseUrl = window.location.origin + window.location.pathname;
  const magic = `${baseUrl}#cid=${encodeURIComponent(cid)}`;
  $("magic-link-code").textContent = magic;
  box.classList.remove("hidden");
}

// ---------------------------------------------------------------------------
// Google Drive REST API Helpers
// ---------------------------------------------------------------------------
async function gapiFetch(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${state.accessToken}`,
      ...(options.headers || {}),
    },
  });
  if (res.status === 401) {
    showToast("Google 登入憑證已過期，請重新點選登入", true);
    logout();
    throw new Error("登入已過期");
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`Google Drive 請求失敗 (${res.status}) ${txt.slice(0, 120)}`);
  }
  if (res.status === 204) return {};
  return res.json();
}

function derivePrivacy(perms = []) {
  if (perms.some((p) => p.type === "anyone")) return "link";
  if (perms.some((p) => p.role !== "owner")) return "shared";
  return "private";
}

function annotateFolder(f) {
  const lockInfo = state.vault[f.id];
  const hasPin = Boolean(lockInfo);
  const isUnlocked = !hasPin || state.unlockedFolders.has(f.id);
  return {
    ...f,
    space: f.space || "drive",
    hasPin,
    isLocked: hasPin && !isUnlocked,
    pinHint: lockInfo?.hint || "",
  };
}

// ---------------------------------------------------------------------------
// Vault Sync (Cloud appDataFolder in Google mode, localStorage in Demo mode)
// ---------------------------------------------------------------------------
async function loadVault() {
  if (state.mode === "demo") {
    try {
      state.vault = JSON.parse(localStorage.getItem(STORAGE_KEYS.demoVault) || "{}");
    } catch {
      state.vault = {};
    }
    if (!state.vault["demo-private"]) {
      const { salt, hash } = await hashPin("1234");
      state.vault["demo-private"] = { salt, hash, hint: "展示用預設密碼：1234" };
      localStorage.setItem(STORAGE_KEYS.demoVault, JSON.stringify(state.vault));
    }
    return;
  }

  const res = await gapiFetch(
    `${GOOGLE_DRIVE_API}/files?spaces=appDataFolder&q=${encodeURIComponent("name = '.drivecinema_vault.json' and trashed = false")}&fields=files(id)&pageSize=1`
  );
  const files = res.files || [];
  if (!files.length) {
    state.cloudVaultFileId = null;
    state.vault = {};
    return;
  }
  state.cloudVaultFileId = files[0].id;
  const dl = await fetch(`${GOOGLE_DRIVE_API}/files/${state.cloudVaultFileId}?alt=media`, {
    headers: { Authorization: `Bearer ${state.accessToken}` },
  });
  state.vault = dl.ok ? await dl.json().catch(() => ({})) : {};
}

async function saveVault() {
  if (state.mode === "demo") {
    localStorage.setItem(STORAGE_KEYS.demoVault, JSON.stringify(state.vault));
    return;
  }
  const payload = JSON.stringify(state.vault);
  if (state.cloudVaultFileId) {
    await fetch(`${GOOGLE_UPLOAD_API}/${state.cloudVaultFileId}?uploadType=media`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${state.accessToken}`,
        "Content-Type": "application/json",
      },
      body: payload,
    });
  } else {
    const initRes = await fetch(`${GOOGLE_UPLOAD_API}?uploadType=resumable&fields=id`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${state.accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": "application/json",
      },
      body: JSON.stringify({ name: ".drivecinema_vault.json", parents: ["appDataFolder"] }),
    });
    const uploadUri = initRes.headers.get("Location");
    if (uploadUri) {
      const putRes = await fetch(uploadUri, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: payload,
      });
      if (putRes.ok) {
        const created = await putRes.json();
        state.cloudVaultFileId = created.id;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Data Operations (Google Drive or Demo)
// ---------------------------------------------------------------------------
async function fetchFolders() {
  if (state.mode === "demo") {
    let list = DEMO_STATE.folders;
    if (state.spaceFilter !== "all") list = list.filter((f) => f.space === state.spaceFilter);
    if (state.searchQuery) {
      const q = state.searchQuery.toLowerCase();
      list = list.filter((f) => f.name.toLowerCase().includes(q));
    }
    return list.map(annotateFolder);
  }

  const spaces = state.spaceFilter === "all" ? ["appDataFolder", "drive"] : [state.spaceFilter];
  const qParts = ["mimeType = 'application/vnd.google-apps.folder'", "trashed = false"];
  if (state.searchQuery) qParts.push(`name contains '${state.searchQuery.replace(/'/g, "\\'")}'`);
  const qStr = encodeURIComponent(qParts.join(" and "));
  const fields = encodeURIComponent("files(id,name,modifiedTime,shared,webViewLink,permissions(id,type,role,emailAddress,displayName))");

  const results = [];
  for (const sp of spaces) {
    try {
      const data = await gapiFetch(
        `${GOOGLE_DRIVE_API}/files?spaces=${sp}&q=${qStr}&orderBy=modifiedTime%20desc&pageSize=100&fields=${fields}`
      );
      for (const f of data.files || []) {
        results.push(
          annotateFolder({
            id: f.id,
            name: f.name,
            space: sp,
            modifiedTime: f.modifiedTime || "",
            privacy: sp === "appDataFolder" ? "private" : derivePrivacy(f.permissions),
            webViewLink: sp === "appDataFolder" ? "" : f.webViewLink || "",
          })
        );
      }
    } catch (e) {
      console.warn(sp, e);
    }
  }
  return results;
}

function formatDriveVideo(f, space) {
  const meta = f.videoMediaMetadata || {};
  return {
    id: f.id,
    name: f.name,
    space,
    mimeType: f.mimeType || "video/mp4",
    size: Number(f.size || 0),
    modifiedTime: f.modifiedTime || "",
    durationMillis: Number(meta.durationMillis || 0),
    height: meta.height || 0,
    rawThumbLink: f.thumbnailLink || "",
    thumbnailUrl: "",
    embedUrl: space === "appDataFolder" ? "" : `https://drive.google.com/file/d/${f.id}/preview`,
    parents: f.parents || [],
  };
}

async function fetchRecentVideos() {
  const lockedIds = new Set(Object.keys(state.vault).filter((id) => !state.unlockedFolders.has(id)));
  if (state.mode === "demo") {
    let list = DEMO_STATE.videos.filter((v) => !lockedIds.has(v.folderId));
    if (state.spaceFilter !== "all") list = list.filter((v) => v.space === state.spaceFilter);
    if (state.searchQuery) {
      const q = state.searchQuery.toLowerCase();
      list = list.filter((v) => v.name.toLowerCase().includes(q));
    }
    return list;
  }

  const spaces = state.spaceFilter === "all" ? ["appDataFolder", "drive"] : [state.spaceFilter];
  const qParts = ["mimeType contains 'video/'", "trashed = false"];
  if (state.searchQuery) qParts.push(`name contains '${state.searchQuery.replace(/'/g, "\\'")}'`);
  const qStr = encodeURIComponent(qParts.join(" and "));
  const fields = encodeURIComponent("files(id,name,mimeType,size,modifiedTime,thumbnailLink,videoMediaMetadata,parents)");

  const vids = [];
  for (const sp of spaces) {
    try {
      const data = await gapiFetch(
        `${GOOGLE_DRIVE_API}/files?spaces=${sp}&q=${qStr}&orderBy=modifiedTime%20desc&pageSize=30&fields=${fields}`
      );
      for (const f of data.files || []) {
        if ((f.parents || []).some((p) => lockedIds.has(p))) continue;
        vids.push(formatDriveVideo(f, sp));
      }
    } catch (e) {
      console.warn(sp, e);
    }
  }
  return vids;
}

async function fetchFolderVideos(folder) {
  if (state.mode === "demo") {
    return DEMO_STATE.videos.filter((v) => v.folderId === folder.id);
  }
  const qStr = encodeURIComponent(`'${folder.id}' in parents and mimeType contains 'video/' and trashed = false`);
  const fields = encodeURIComponent("files(id,name,mimeType,size,modifiedTime,thumbnailLink,videoMediaMetadata,parents)");
  const data = await gapiFetch(
    `${GOOGLE_DRIVE_API}/files?spaces=${folder.space}&q=${qStr}&orderBy=modifiedTime%20desc&pageSize=100&fields=${fields}`
  );
  return (data.files || []).map((f) => formatDriveVideo(f, folder.space));
}

async function hydrateThumbnails(videos) {
  if (state.mode !== "google") return;
  for (const v of videos) {
    if (!v.rawThumbLink) continue;
    if (state.thumbCache.has(v.id)) {
      v.thumbnailUrl = state.thumbCache.get(v.id);
      continue;
    }
    try {
      const hiRes = v.rawThumbLink.replace("=s220", "=s640");
      const r = await fetch(hiRes, { headers: { Authorization: `Bearer ${state.accessToken}` } });
      if (r.ok) {
        const url = URL.createObjectURL(await r.blob());
        state.thumbCache.set(v.id, url);
        v.thumbnailUrl = url;
        const img = document.querySelector(`.video-card[data-video-id="${CSS.escape(v.id)}"] img`);
        if (img) img.src = url;
      }
    } catch {}
  }
}

// ---------------------------------------------------------------------------
// Auth & App Lifecycle
// ---------------------------------------------------------------------------
function init() {
  // Support magic bookmark #cid=... so mobile doesn't have to re-type Client ID!
  if (window.location.hash.includes("cid=")) {
    const hashParams = new URLSearchParams(window.location.hash.slice(1));
    const cid = hashParams.get("cid");
    if (cid) {
      localStorage.setItem(STORAGE_KEYS.clientId, cid.trim());
      history.replaceState({}, "", window.location.pathname);
      showToast("已自動匯入 Google Client ID，現在可以直接登入！");
    }
  }

  $("setup-origin-uri").textContent = window.location.origin;
  $("google-client-id-input").value = getClientId();
  updateMagicLinkUI();
  bindEvents();

  if (!getClientId()) {
    $("login-config-hint").classList.remove("hidden");
  }
}

function startGoogleLogin() {
  const clientId = getClientId();
  if (!clientId) {
    openModal("modal-setup");
    return;
  }
  if (!window.google?.accounts?.oauth2) {
    showToast("Google 登入元件載入中，請稍候 1 秒再試", true);
    return;
  }
  state.tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: GOOGLE_SCOPES,
    callback: async (resp) => {
      if (resp.error) {
        showToast(`Google 登入取消或失敗：${resp.error}`, true);
        return;
      }
      state.accessToken = resp.access_token;
      state.mode = "google";
      try {
        state.user = await gapiFetch(GOOGLE_USERINFO_URL);
      } catch {
        state.user = { name: "Google 使用者" };
      }
      await enterApp();
    },
  });
  state.tokenClient.requestAccessToken({ prompt: "consent" });
}

async function startDemoLogin() {
  state.mode = "demo";
  state.user = { name: "劇院體驗帳號", email: "demo@drivecinema.app" };
  await enterApp();
  showToast("已進入展示模式（隱形私密資料夾預設密碼：1234）");
}

async function enterApp() {
  state.unlockedFolders.clear();
  await loadVault();
  $("login-view").classList.add("hidden");
  $("app-view").classList.remove("hidden");

  const badge = $("mode-badge");
  if (state.mode === "demo") {
    badge.textContent = "展示模式";
    badge.classList.add("demo");
  } else {
    badge.textContent = "GOOGLE DRIVE";
    badge.classList.remove("demo");
  }
  $("user-name").textContent = state.user?.name || "";
  await refreshDashboard();
}

function logout() {
  state.mode = null;
  state.accessToken = null;
  state.user = null;
  state.currentFolder = null;
  state.unlockedFolders.clear();
  $("app-view").classList.add("hidden");
  $("login-view").classList.remove("hidden");
}

async function refreshDashboard() {
  try {
    state.folders = await fetchFolders();
    state.recentVideos = await fetchRecentVideos();
    $("btn-relock-all").classList.toggle("hidden", state.unlockedFolders.size === 0);
    renderHero();
    renderFolders();
    renderContinueWatching();
    renderRecentVideos();
    hydrateThumbnails(state.recentVideos);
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
    $("hero-meta").textContent = "Google Drive 隱形劇院";
    $("hero-desc").textContent = "建立隱形資料夾、設定跨裝置密碼鎖，拖曳影片即可立即線上播放。";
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
  $("hero-meta").textContent = parts.join(" • ") || "HD 線上播放";
  $("hero-desc").textContent = "支援隱形保險庫、跨裝置密碼鎖、手機／電腦直接上傳與一鍵刪除。";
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
      const folder = state.folders.find((x) => x.id === card.dataset.folderId);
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
  const thumb = video.thumbnailUrl || state.thumbCache.get(video.id) || "";
  return `
    <div class="video-card" data-video-id="${escapeHtml(video.id)}">
      <div class="video-thumb">
        <button class="video-delete-btn" data-delete-video-id="${escapeHtml(video.id)}" title="直接刪除此影片">🗑️</button>
        ${
          thumb
            ? `<img src="${escapeHtml(thumb)}" alt="${escapeHtml(cleanName)}" loading="lazy" />`
            : `<img src="" alt="" style="display:none" /><div class="video-thumb-placeholder">🎬</div>`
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
    grid.innerHTML = `<div class="muted-text">目前沒有可顯示的影片，點進任一資料夾即可上傳影片。</div>`;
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
        await deleteVideoItem(vid);
        return;
      }
      openPlayer(vid);
    });
  });
}

async function deleteVideoItem(vid) {
  const label = vid.space === "appDataFolder" ? "永久刪除" : "移至垃圾桶";
  if (!confirm(`確定要將「${vid.name}」${label}嗎？`)) return;
  try {
    if (state.mode === "demo") {
      DEMO_STATE.videos = DEMO_STATE.videos.filter((v) => v.id !== vid.id);
    } else if (vid.space === "appDataFolder") {
      await gapiFetch(`${GOOGLE_DRIVE_API}/files/${encodeURIComponent(vid.id)}`, { method: "DELETE" });
    } else {
      await gapiFetch(`${GOOGLE_DRIVE_API}/files/${encodeURIComponent(vid.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trashed: true }),
      });
    }
    showToast(`已刪除「${vid.name}」`);
    if (state.currentFolder) {
      state.currentFolderVideos = await fetchFolderVideos(state.currentFolder);
      showFolderDetailView();
    } else {
      await refreshDashboard();
    }
  } catch (err) {
    showToast(err.message, true);
  }
}

// ---------------------------------------------------------------------------
// Folder Navigation & Unlock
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
    state.currentFolder = folder;
    state.currentFolderVideos = await fetchFolderVideos(folder);
    showFolderDetailView();
    hydrateThumbnails(state.currentFolderVideos);
  } catch (err) {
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

  if (!isHiddenVault) {
    try {
      const data = await loadFolderPermissions(folder);
      renderPermissionsUI(data);
    } catch (err) {
      showToast(err.message, true);
    }
  }

  const banner = $("pin-status-banner");
  const currentPinGroup = $("current-pin-group");
  const removeBtn = $("btn-remove-pin");
  $("lock-current-pin").value = "";
  $("lock-new-pin").value = "";
  $("lock-pin-hint").value = folder.pinHint || "";
  $("lock-form-error").classList.add("hidden");

  if (folder.hasPin) {
    banner.className = "status-banner locked";
    banner.textContent = "🛡️ 此資料夾目前已啟用跨裝置網頁密碼鎖";
    currentPinGroup.classList.remove("hidden");
    removeBtn.classList.remove("hidden");
  } else {
    banner.className = "status-banner";
    banner.textContent = "尚未設定網頁密碼鎖";
    currentPinGroup.classList.add("hidden");
    removeBtn.classList.add("hidden");
  }
}

async function loadFolderPermissions(folder) {
  if (state.mode === "demo") {
    const f = DEMO_STATE.folders.find((x) => x.id === folder.id);
    return { privacy: f.privacy, webViewLink: f.webViewLink, permissions: f.permissions };
  }
  const data = await gapiFetch(
    `${GOOGLE_DRIVE_API}/files/${encodeURIComponent(folder.id)}?fields=${encodeURIComponent("id,webViewLink,permissions(id,type,role,emailAddress,displayName)")}`
  );
  return {
    privacy: derivePrivacy(data.permissions),
    webViewLink: data.webViewLink || "",
    permissions: data.permissions || [],
  };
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
  list.innerHTML = (data.permissions || [])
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
      const f = state.privacyTargetFolder;
      try {
        if (state.mode === "demo") {
          const target = DEMO_STATE.folders.find((x) => x.id === f.id);
          target.permissions = target.permissions.filter((p) => p.id !== btn.dataset.permId);
          target.privacy = derivePrivacy(target.permissions);
        } else {
          await gapiFetch(
            `${GOOGLE_DRIVE_API}/files/${encodeURIComponent(f.id)}/permissions/${encodeURIComponent(btn.dataset.permId)}`,
            { method: "DELETE" }
          );
        }
        const updated = await loadFolderPermissions(f);
        renderPermissionsUI(updated);
        f.privacy = updated.privacy;
        await refreshDashboard();
        showToast("已移除權限");
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Drag & Drop + Direct Browser-to-Google-Drive Resumable Upload
// ---------------------------------------------------------------------------
function uploadFiles(fileList) {
  const files = Array.from(fileList).filter((f) => f.type.startsWith("video/") || /\.(mp4|mov|mkv|webm|avi|m4v)$/i.test(f.name));
  if (!files.length) {
    showToast("請選擇影片檔案（MP4、MOV、WebM、MKV 等）", true);
    return;
  }
  let targetFolder = state.currentFolder || state.folders.find((f) => !f.isLocked);
  if (!targetFolder) {
    showToast("請先建立或解鎖一個資料夾再上傳影片", true);
    return;
  }
  $("upload-drawer").classList.remove("hidden");
  files.forEach((file) => uploadSingleFile(targetFolder, file));
}

async function uploadSingleFile(folder, file) {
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

  if (state.mode === "demo") {
    pctEl.textContent = "完成 ✓";
    fillEl.style.width = "100%";
    fillEl.classList.add("done");
    const vidObj = {
      id: `demo-local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      folderId: folder.id,
      space: folder.space,
      name: file.name,
      mimeType: file.type || "video/mp4",
      size: file.size,
      durationMillis: 0,
      height: 0,
      thumbnailUrl: "",
      directUrl: URL.createObjectURL(file),
    };
    DEMO_STATE.videos.unshift(vidObj);
    showToast(`已上傳「${file.name}」（展示模式可直接點開播放！）`);
    if (state.currentFolder?.id === folder.id) {
      state.currentFolderVideos = await fetchFolderVideos(folder);
      showFolderDetailView();
    } else {
      await refreshDashboard();
    }
    return;
  }

  try {
    const mimeType = file.type || "video/mp4";
    const initRes = await fetch(
      `${GOOGLE_UPLOAD_API}?uploadType=resumable&fields=id,name,mimeType,size,modifiedTime,thumbnailLink,videoMediaMetadata,parents`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${state.accessToken}`,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": mimeType,
          "X-Upload-Content-Length": String(file.size),
        },
        body: JSON.stringify({ name: file.name, parents: [folder.id] }),
      }
    );
    if (!initRes.ok) throw new Error(`初始化上傳失敗 (${initRes.status})`);
    const uploadUri = initRes.headers.get("Location");
    if (!uploadUri) throw new Error("Google Drive 未回傳續傳網址");

    await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", uploadUri, true);
      xhr.setRequestHeader("Content-Type", mimeType);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          const pct = Math.round((e.loaded / e.total) * 100);
          pctEl.textContent = `${pct}%`;
          fillEl.style.width = `${pct}%`;
        }
      };
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`上傳失敗 (${xhr.status})`)));
      xhr.onerror = () => reject(new Error("網路錯誤"));
      xhr.send(file);
    });

    pctEl.textContent = "完成 ✓";
    fillEl.style.width = "100%";
    fillEl.classList.add("done");
    showToast(`已上傳「${file.name}」`);
    if (state.currentFolder?.id === folder.id) {
      state.currentFolderVideos = await fetchFolderVideos(folder);
      showFolderDetailView();
    } else {
      await refreshDashboard();
    }
  } catch (err) {
    pctEl.textContent = "失敗";
    showToast(`上傳失敗：${err.message}`, true);
  }
}

// ---------------------------------------------------------------------------
// Theater Video Player (Authenticated Blob Stream + Google Embed Fallback)
// ---------------------------------------------------------------------------
async function openPlayer(video) {
  state.activeVideo = video;
  $("player-title").textContent = video.name;
  $("modal-player").classList.remove("hidden");
  document.body.style.overflow = "hidden";
  $("btn-mode-embed").classList.toggle("hidden", !video.embedUrl);
  await setPlayerMode("stream");
}

async function setPlayerMode(mode) {
  const video = state.activeVideo;
  if (!video) return;

  const videoEl = $("video-element");
  const html5Wrap = $("html5-player-wrap");
  const embedFrame = $("embed-player-frame");
  const loadingEl = $("player-loading");
  const btnStream = $("btn-mode-stream");
  const btnEmbed = $("btn-mode-embed");

  if (mode === "embed" && video.embedUrl) {
    videoEl.pause();
    loadingEl.classList.add("hidden");
    html5Wrap.classList.add("hidden");
    embedFrame.classList.remove("hidden");
    embedFrame.src = video.embedUrl;
    btnStream.classList.remove("active");
    btnEmbed.classList.add("active");
    return;
  }

  embedFrame.src = "";
  embedFrame.classList.add("hidden");
  btnStream.classList.add("active");
  btnEmbed.classList.remove("active");

  if (state.activeVideoObjectUrl) {
    URL.revokeObjectURL(state.activeVideoObjectUrl);
    state.activeVideoObjectUrl = null;
  }

  let playSrc = video.directUrl || "";
  if (state.mode === "google") {
    html5Wrap.classList.add("hidden");
    loadingEl.classList.remove("hidden");
    $("player-loading-text").textContent = "正在從 Google 雲端安全載入影片...";
    try {
      const resp = await fetch(`${GOOGLE_DRIVE_API}/files/${encodeURIComponent(video.id)}?alt=media`, {
        headers: { Authorization: `Bearer ${state.accessToken}` },
      });
      if (!resp.ok) throw new Error(`無法載入影片 (${resp.status})`);
      const total = Number(resp.headers.get("content-length") || video.size || 0);
      if (resp.body && total > 0) {
        const reader = resp.body.getReader();
        const chunks = [];
        let received = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          received += value.length;
          const pct = Math.min(100, Math.round((received / total) * 100));
          $("player-loading-text").textContent = `正在從 Google 雲端安全載入影片... ${pct}%`;
        }
        const blob = new Blob(chunks, { type: video.mimeType || "video/mp4" });
        playSrc = URL.createObjectURL(blob);
      } else {
        const blob = await resp.blob();
        playSrc = URL.createObjectURL(blob);
      }
      state.activeVideoObjectUrl = playSrc;
    } catch (err) {
      loadingEl.classList.add("hidden");
      showToast(err.message, true);
      if (video.embedUrl) setPlayerMode("embed");
      return;
    }
    loadingEl.classList.add("hidden");
  }

  html5Wrap.classList.remove("hidden");
  videoEl.src = playSrc;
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
  if (state.activeVideoObjectUrl) {
    URL.revokeObjectURL(state.activeVideoObjectUrl);
    state.activeVideoObjectUrl = null;
  }
  $("embed-player-frame").src = "";
  $("player-loading").classList.add("hidden");
  $("modal-player").classList.add("hidden");
  document.body.style.overflow = "";
  state.activeVideo = null;
  if (state.currentFolder) showFolderDetailView();
  else {
    renderContinueWatching();
    renderRecentVideos();
  }
}

// ---------------------------------------------------------------------------
// Modals & Event Bindings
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
  window.addEventListener("scroll", () => $("navbar").classList.toggle("scrolled", window.scrollY > 24));

  $("btn-google-login").addEventListener("click", startGoogleLogin);
  $("btn-demo-login").addEventListener("click", startDemoLogin);
  $("btn-open-setup-top").addEventListener("click", () => {
    updateMagicLinkUI();
    openModal("modal-setup");
  });
  $("btn-open-setup-nav").addEventListener("click", () => {
    updateMagicLinkUI();
    openModal("modal-setup");
  });
  $("btn-logout").addEventListener("click", logout);

  $("btn-copy-origin").addEventListener("click", () => {
    navigator.clipboard.writeText($("setup-origin-uri").textContent);
    showToast("已複製 JavaScript 來源網址");
  });
  $("btn-copy-magic-link").addEventListener("click", () => {
    navigator.clipboard.writeText($("magic-link-code").textContent);
    showToast("已複製手機免重填專屬網址");
  });
  $("btn-save-client-id").addEventListener("click", () => {
    const cid = $("google-client-id-input").value.trim();
    if (!cid) {
      showToast("請先貼上 Google Client ID", true);
      return;
    }
    localStorage.setItem(STORAGE_KEYS.clientId, cid);
    $("login-config-hint").classList.add("hidden");
    updateMagicLinkUI();
    showToast("已儲存 Google Client ID！現在可以點選「登入 Google 雲端硬碟」");
    closeModal("modal-setup");
  });

  $("nav-logo").addEventListener("click", backToHome);
  $("nav-home").addEventListener("click", backToHome);
  $("nav-folders").addEventListener("click", () => {
    backToHome();
    setTimeout(() => $("folders-grid").scrollIntoView({ behavior: "smooth" }), 80);
  });
  $("btn-back-home").addEventListener("click", backToHome);

  let searchTimer;
  $("search-input").addEventListener("input", (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.searchQuery = e.target.value.trim();
      refreshDashboard();
    }, 280);
  });

  document.querySelectorAll("#space-tabs .space-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.spaceFilter = btn.dataset.space;
      document.querySelectorAll("#space-tabs .space-tab").forEach((b) => {
        b.classList.toggle("active", b.dataset.space === state.spaceFilter);
      });
      refreshDashboard();
    });
  });

  // Create Folder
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
      let folder;
      if (state.mode === "demo") {
        const fid = `demo-folder-${Date.now()}`;
        const perms = [{ id: "owner", type: "user", role: "owner", displayName: "你（擁有者）" }];
        if (space === "drive" && privacy === "link") {
          perms.push({ id: "anyone", type: "anyone", role: "reader", displayName: "知道連結的任何人" });
        }
        folder = {
          id: fid,
          name,
          space,
          modifiedTime: new Date().toISOString(),
          privacy,
          webViewLink: space === "appDataFolder" ? "" : `https://drive.google.com/drive/folders/${fid}`,
          permissions: perms,
        };
        DEMO_STATE.folders.unshift(folder);
      } else {
        const body = { name, mimeType: "application/vnd.google-apps.folder" };
        if (space === "appDataFolder") body.parents = ["appDataFolder"];
        const created = await gapiFetch(`${GOOGLE_DRIVE_API}/files?fields=id,name,modifiedTime,webViewLink`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (space === "drive" && privacy === "link") {
          await gapiFetch(`${GOOGLE_DRIVE_API}/files/${created.id}/permissions`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ type: "anyone", role: "reader" }),
          });
        }
        folder = {
          id: created.id,
          name: created.name,
          space,
          modifiedTime: created.modifiedTime || "",
          privacy,
          webViewLink: space === "appDataFolder" ? "" : created.webViewLink || "",
        };
      }

      if (enablePin && pin) {
        const { salt, hash } = await hashPin(pin);
        state.vault[folder.id] = { salt, hash, hint: pinHint };
        await saveVault();
        state.unlockedFolders.add(folder.id);
      }

      closeModal("modal-create-folder");
      showToast(`已建立${space === "appDataFolder" ? "隱形" : ""}資料夾「${folder.name}」`);
      await refreshDashboard();
      openFolder(annotateFolder(folder));
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Unlock folder
  $("form-unlock").addEventListener("submit", async (e) => {
    e.preventDefault();
    const folder = state.pendingUnlockFolder;
    const lockInfo = state.vault[folder.id];
    const ok = !lockInfo || (await verifyPin($("unlock-pin-input").value.trim(), lockInfo.salt, lockInfo.hash));
    if (!ok) {
      const errEl = $("unlock-error");
      errEl.textContent = "密碼錯誤，請再試一次";
      errEl.classList.remove("hidden");
      $("unlock-pin-input").select();
      return;
    }
    state.unlockedFolders.add(folder.id);
    closeModal("modal-unlock");
    folder.isLocked = false;
    $("btn-relock-all").classList.remove("hidden");
    showToast(`已解鎖「${folder.name}」`);
    await openFolder(folder);
  });

  $("btn-relock-all").addEventListener("click", () => {
    state.unlockedFolders.clear();
    showToast("已重新鎖定所有私密資料夾");
    backToHome();
  });
  $("btn-folder-relock").addEventListener("click", () => {
    if (!state.currentFolder) return;
    state.unlockedFolders.delete(state.currentFolder.id);
    showToast(`已重新鎖定「${state.currentFolder.name}」`);
    backToHome();
  });

  $("btn-folder-privacy").addEventListener("click", () => {
    if (state.currentFolder) openPrivacyModal(state.currentFolder);
  });

  $("btn-folder-delete").addEventListener("click", async () => {
    const f = state.currentFolder;
    if (!f) return;
    const label = f.space === "appDataFolder" ? "永久刪除" : "移至垃圾桶";
    if (!confirm(`確定要將資料夾「${f.name}」${label}嗎？`)) return;
    try {
      if (state.mode === "demo") {
        DEMO_STATE.folders = DEMO_STATE.folders.filter((x) => x.id !== f.id);
        DEMO_STATE.videos = DEMO_STATE.videos.filter((v) => v.folderId !== f.id);
      } else if (f.space === "appDataFolder") {
        await gapiFetch(`${GOOGLE_DRIVE_API}/files/${encodeURIComponent(f.id)}`, { method: "DELETE" });
      } else {
        await gapiFetch(`${GOOGLE_DRIVE_API}/files/${encodeURIComponent(f.id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ trashed: true }),
        });
      }
      if (state.vault[f.id]) {
        delete state.vault[f.id];
        await saveVault();
      }
      showToast(`已刪除資料夾「${f.name}」`);
      backToHome();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Privacy modal tabs & controls
  document.querySelectorAll("#modal-privacy .tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchModalTab(btn.dataset.tab));
  });

  document.querySelectorAll('input[name="privacyMode"]').forEach((radio) => {
    radio.addEventListener("change", async (e) => {
      const f = state.privacyTargetFolder;
      if (!f) return;
      try {
        if (state.mode === "demo") {
          const target = DEMO_STATE.folders.find((x) => x.id === f.id);
          if (e.target.value === "private") target.permissions = target.permissions.filter((p) => p.type !== "anyone");
          else if (!target.permissions.some((p) => p.type === "anyone")) {
            target.permissions.push({ id: "anyone", type: "anyone", role: "reader", displayName: "知道連結的任何人" });
          }
          target.privacy = derivePrivacy(target.permissions);
        } else if (e.target.value === "private") {
          const data = await loadFolderPermissions(f);
          for (const p of data.permissions) {
            if (p.type === "anyone") {
              await gapiFetch(`${GOOGLE_DRIVE_API}/files/${encodeURIComponent(f.id)}/permissions/${encodeURIComponent(p.id)}`, {
                method: "DELETE",
              });
            }
          }
        } else {
          await gapiFetch(`${GOOGLE_DRIVE_API}/files/${encodeURIComponent(f.id)}/permissions`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ type: "anyone", role: "reader" }),
          });
        }
        const updated = await loadFolderPermissions(f);
        renderPermissionsUI(updated);
        f.privacy = updated.privacy;
        await refreshDashboard();
        showToast(e.target.value === "link" ? "已開啟連結檢視權限" : "已設為僅限自己");
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  $("btn-copy-link").addEventListener("click", () => {
    navigator.clipboard.writeText($("share-link-input").value);
    showToast("已複製分享連結");
  });

  $("btn-add-share").addEventListener("click", async () => {
    const f = state.privacyTargetFolder;
    const email = $("share-email-input").value.trim();
    const role = $("share-role-select").value;
    if (!email || !email.includes("@")) return;
    try {
      if (state.mode === "demo") {
        const target = DEMO_STATE.folders.find((x) => x.id === f.id);
        target.permissions.push({ id: `p-${Date.now()}`, type: "user", role, emailAddress: email, displayName: email });
        target.privacy = derivePrivacy(target.permissions);
      } else {
        await gapiFetch(`${GOOGLE_DRIVE_API}/files/${encodeURIComponent(f.id)}/permissions?sendNotificationEmail=true`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "user", role, emailAddress: email }),
        });
      }
      $("share-email-input").value = "";
      renderPermissionsUI(await loadFolderPermissions(f));
      showToast(`已分享給 ${email}`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Save / Remove PIN Lock
  $("form-pin-lock").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = state.privacyTargetFolder;
    const currentPin = $("lock-current-pin").value.trim();
    const newPin = $("lock-new-pin").value.trim();
    const hint = $("lock-pin-hint").value.trim();
    const errEl = $("lock-form-error");
    errEl.classList.add("hidden");

    const existing = state.vault[f.id];
    if (existing && !(await verifyPin(currentPin, existing.salt, existing.hash))) {
      errEl.textContent = "目前的密碼不正確";
      errEl.classList.remove("hidden");
      return;
    }
    if (newPin.length < 4) {
      errEl.textContent = "新密碼至少需要 4 個字元";
      errEl.classList.remove("hidden");
      return;
    }
    const { salt, hash } = await hashPin(newPin);
    state.vault[f.id] = { salt, hash, hint };
    await saveVault();
    state.unlockedFolders.add(f.id);
    f.hasPin = true;
    f.isLocked = false;
    f.pinHint = hint;
    closeModal("modal-privacy");
    showToast(`已為「${f.name}」設定跨裝置密碼鎖`);
    if (state.currentFolder?.id === f.id) showFolderDetailView();
    await refreshDashboard();
  });

  $("btn-remove-pin").addEventListener("click", async () => {
    const f = state.privacyTargetFolder;
    const currentPin = $("lock-current-pin").value.trim();
    const errEl = $("lock-form-error");
    errEl.classList.add("hidden");
    const existing = state.vault[f.id];
    if (existing && !(await verifyPin(currentPin, existing.salt, existing.hash))) {
      errEl.textContent = "目前的密碼不正確";
      errEl.classList.remove("hidden");
      return;
    }
    delete state.vault[f.id];
    await saveVault();
    state.unlockedFolders.delete(f.id);
    f.hasPin = false;
    f.isLocked = false;
    closeModal("modal-privacy");
    showToast(`已解除「${f.name}」的密碼鎖`);
    if (state.currentFolder?.id === f.id) showFolderDetailView();
    await refreshDashboard();
  });

  // Upload & Drag-and-Drop
  $("hero-upload-btn").addEventListener("click", () => {
    const firstUnlocked = state.folders.find((f) => !f.isLocked);
    if (firstUnlocked) openFolder(firstUnlocked).then(() => $("file-upload-input").click());
    else openCreateModal();
  });
  $("file-upload-input").addEventListener("change", (e) => {
    if (e.target.files?.length) uploadFiles(e.target.files);
    e.target.value = "";
  });
  $("inline-dropzone").addEventListener("click", () => $("file-upload-input").click());
  $("btn-close-upload-drawer").addEventListener("click", () => $("upload-drawer").classList.add("hidden"));

  let dragCounter = 0;
  window.addEventListener("dragenter", (e) => {
    if (!state.mode) return;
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
    if (state.mode && e.dataTransfer?.files?.length) uploadFiles(e.dataTransfer.files);
  });

  // Player controls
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
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await $("video-element").requestPictureInPicture();
    } catch {
      showToast("目前瀏覽器不支援子母畫面", true);
    }
  });
  $("btn-delete-video").addEventListener("click", async () => {
    if (!state.activeVideo) return;
    const vid = state.activeVideo;
    closePlayer();
    await deleteVideoItem(vid);
  });

  setInterval(() => {
    const v = $("video-element");
    if (state.activeVideo && !v.paused && v.duration) {
      saveWatchProgress(state.activeVideo.id, v.currentTime, v.duration);
    }
  }, 2500);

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

  document.querySelectorAll(".modal-close").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.dataset.close));
  });
}

init();

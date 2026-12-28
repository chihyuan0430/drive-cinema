import hashlib
import hmac
import json
import mimetypes
import os
import secrets
import time
import urllib.parse
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, File, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
DEMO_UPLOADS_DIR = DATA_DIR / "demo_uploads"
STATIC_DIR = BASE_DIR / "static"
VAULT_FILE = DATA_DIR / "vault.json"
TOKENS_FILE = DATA_DIR / "tokens.json"

DATA_DIR.mkdir(parents=True, exist_ok=True)
DEMO_UPLOADS_DIR.mkdir(parents=True, exist_ok=True)

load_dotenv(BASE_DIR / ".env")

GOOGLE_CLIENT_ID = os.getenv("GOOGLE_CLIENT_ID", "").strip()
GOOGLE_CLIENT_SECRET = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()
REDIRECT_URI = os.getenv("REDIRECT_URI", "http://localhost:8000/auth/callback").strip()

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo"
GOOGLE_DRIVE_API = "https://www.googleapis.com/drive/v3"
GOOGLE_UPLOAD_API = "https://www.googleapis.com/upload/drive/v3/files"
GOOGLE_SCOPES = [
    "https://www.googleapis.com/auth/drive",
    "https://www.googleapis.com/auth/drive.appdata",
    "https://www.googleapis.com/auth/userinfo.email",
    "https://www.googleapis.com/auth/userinfo.profile",
]

app = FastAPI(title="DriveCinema - Google 雲端劇院")
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

# In-memory session store: sid -> dict
SESSIONS: Dict[str, Dict[str, Any]] = {}


# ---------------------------------------------------------------------------
# Helpers: Vault (PBKDF2 PIN hashing) & Persistent Token Store
# ---------------------------------------------------------------------------
def _load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def _save_json(path: Path, data: Any) -> None:
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def hash_pin(pin: str, salt: Optional[str] = None) -> tuple[str, str]:
    if not salt:
        salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return salt, dk.hex()


def verify_pin(pin: str, salt: str, expected_hex: str) -> bool:
    _, actual_hex = hash_pin(pin, salt)
    return hmac.compare_digest(actual_hex, expected_hex)


def get_vault() -> Dict[str, Any]:
    return _load_json(VAULT_FILE, {})


def save_vault(vault: Dict[str, Any]) -> None:
    _save_json(VAULT_FILE, vault)


def is_google_configured() -> bool:
    return bool(GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET)


def get_or_create_session(request: Request, response: Optional[Response] = None) -> tuple[str, Dict[str, Any]]:
    sid = request.cookies.get("dc_session")
    if sid and sid in SESSIONS:
        return sid, SESSIONS[sid]

    # Try restoring saved local Google token on restart
    saved = _load_json(TOKENS_FILE, {})
    if sid and sid in saved:
        SESSIONS[sid] = {
            "mode": "google",
            "tokens": saved[sid].get("tokens"),
            "user": saved[sid].get("user"),
            "unlocked_folders": set(),
        }
        return sid, SESSIONS[sid]

    new_sid = secrets.token_urlsafe(32)
    SESSIONS[new_sid] = {
        "mode": None,
        "tokens": None,
        "user": None,
        "unlocked_folders": set(),
    }
    if response is not None:
        response.set_cookie(
            key="dc_session",
            value=new_sid,
            httponly=True,
            samesite="lax",
            max_age=60 * 60 * 24 * 30,
        )
    return new_sid, SESSIONS[new_sid]


def persist_google_session(sid: str, session: Dict[str, Any]) -> None:
    saved = _load_json(TOKENS_FILE, {})
    saved[sid] = {
        "tokens": session.get("tokens"),
        "user": session.get("user"),
    }
    _save_json(TOKENS_FILE, saved)


def remove_persisted_session(sid: str) -> None:
    saved = _load_json(TOKENS_FILE, {})
    if sid in saved:
        del saved[sid]
        _save_json(TOKENS_FILE, saved)


# ---------------------------------------------------------------------------
# Demo Mode Dataset (so user can experience everything immediately!)
# ---------------------------------------------------------------------------
def _init_demo_state() -> Dict[str, Any]:
    vault = get_vault()
    if "demo-private" not in vault:
        salt, h = hash_pin("1234")
        vault["demo-private"] = {"salt": salt, "hash": h, "hint": "展示用預設密碼：1234"}
        save_vault(vault)

    return {
        "folders": [
            {
                "id": "demo-private",
                "name": "隱形私人劇院（Drive App 看不到）",
                "space": "appDataFolder",
                "modifiedTime": "2026-12-28T09:10:00Z",
                "privacy": "private",
                "webViewLink": "",
                "permissions": [
                    {"id": "owner", "type": "user", "role": "owner", "emailAddress": "demo@drivecinema.app", "displayName": "你（僅限本網頁存取）"}
                ],
            },
            {
                "id": "demo-hidden-2",
                "name": "我的專屬收藏（隱形空間）",
                "space": "appDataFolder",
                "modifiedTime": "2026-12-28T08:00:00Z",
                "privacy": "private",
                "webViewLink": "",
                "permissions": [
                    {"id": "owner", "type": "user", "role": "owner", "emailAddress": "demo@drivecinema.app", "displayName": "你（僅限本網頁存取）"}
                ],
            },
            {
                "id": "demo-cinema",
                "name": "精選電影與短片",
                "space": "drive",
                "modifiedTime": "2026-12-27T14:20:00Z",
                "privacy": "private",
                "webViewLink": "https://drive.google.com/drive/folders/demo-cinema",
                "permissions": [
                    {"id": "owner", "type": "user", "role": "owner", "emailAddress": "demo@drivecinema.app", "displayName": "你（擁有者）"}
                ],
            },
            {
                "id": "demo-travel",
                "name": "旅遊紀錄 Vlog",
                "space": "drive",
                "modifiedTime": "2026-12-25T18:45:00Z",
                "privacy": "link",
                "webViewLink": "https://drive.google.com/drive/folders/demo-travel",
                "permissions": [
                    {"id": "owner", "type": "user", "role": "owner", "emailAddress": "demo@drivecinema.app", "displayName": "你（擁有者）"},
                    {"id": "anyoneWithLink", "type": "anyone", "role": "reader", "displayName": "知道連結的任何人"},
                ],
            },
        ],
        "videos": [
            {
                "id": "demo-vid-1",
                "folderId": "demo-cinema",
                "space": "drive",
                "name": "Big Buck Bunny (1080p 劇院示範).mp4",
                "mimeType": "video/mp4",
                "size": 158008374,
                "modifiedTime": "2026-12-27T14:20:00Z",
                "durationMillis": 596000,
                "width": 1920,
                "height": 1080,
                "thumbnailUrl": "https://storage.googleapis.com/gtv-videos-bucket/sample/images/BigBuckBunny.jpg",
                "streamUrl": "https://storage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4",
            },
            {
                "id": "demo-vid-2",
                "folderId": "demo-hidden-2",
                "space": "appDataFolder",
                "name": "Tears of Steel 隱形收藏.mp4",
                "mimeType": "video/mp4",
                "size": 185402112,
                "modifiedTime": "2026-12-26T21:15:00Z",
                "durationMillis": 734000,
                "width": 1920,
                "height": 800,
                "thumbnailUrl": "https://storage.googleapis.com/gtv-videos-bucket/sample/images/TearsOfSteel.jpg",
                "streamUrl": "https://storage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4",
            },
            {
                "id": "demo-vid-3",
                "folderId": "demo-travel",
                "space": "drive",
                "name": "For Bigger Escapes 公路旅行.mp4",
                "mimeType": "video/mp4",
                "size": 2299653,
                "modifiedTime": "2026-12-25T18:45:00Z",
                "durationMillis": 15000,
                "width": 1280,
                "height": 720,
                "thumbnailUrl": "https://storage.googleapis.com/gtv-videos-bucket/sample/images/ForBiggerEscapes.jpg",
                "streamUrl": "https://storage.googleapis.com/gtv-videos-bucket/sample/ForBiggerEscapes.mp4",
            },
            {
                "id": "demo-vid-5",
                "folderId": "demo-private",
                "space": "appDataFolder",
                "name": "Sintel 典藏版（隱形＋密碼鎖）.mp4",
                "mimeType": "video/mp4",
                "size": 129241752,
                "modifiedTime": "2026-12-28T09:10:00Z",
                "durationMillis": 888000,
                "width": 1280,
                "height": 544,
                "thumbnailUrl": "https://storage.googleapis.com/gtv-videos-bucket/sample/images/Sintel.jpg",
                "streamUrl": "https://storage.googleapis.com/gtv-videos-bucket/sample/Sintel.mp4",
            },
        ],
    }


DEMO_STATE = _init_demo_state()


# ---------------------------------------------------------------------------
# Google OAuth & Token Refresh
# ---------------------------------------------------------------------------
async def get_valid_access_token(sid: str, session: Dict[str, Any]) -> str:
    tokens = session.get("tokens")
    if not tokens:
        raise HTTPException(status_code=401, detail="尚未登入 Google 雲端硬碟")

    expires_at = tokens.get("expires_at", 0)
    if time.time() < expires_at - 60:
        return tokens["access_token"]

    refresh_token = tokens.get("refresh_token")
    if not refresh_token:
        raise HTTPException(status_code=401, detail="登入已過期，請重新登入 Google 帳號")

    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.post(
            GOOGLE_TOKEN_URL,
            data={
                "client_id": GOOGLE_CLIENT_ID,
                "client_secret": GOOGLE_CLIENT_SECRET,
                "refresh_token": refresh_token,
                "grant_type": "refresh_token",
            },
        )
    if resp.status_code != 200:
        raise HTTPException(status_code=401, detail="無法更新 Google 登入憑證，請重新登入")

    new_data = resp.json()
    tokens["access_token"] = new_data["access_token"]
    tokens["expires_at"] = time.time() + int(new_data.get("expires_in", 3600))
    session["tokens"] = tokens
    persist_google_session(sid, session)
    return tokens["access_token"]


def _derive_privacy(permissions: List[Dict[str, Any]]) -> str:
    if any(p.get("type") == "anyone" for p in permissions):
        return "link"
    non_owner = [p for p in permissions if p.get("role") != "owner"]
    if non_owner:
        return "shared"
    return "private"


def get_redirect_uri(request: Request) -> str:
    env_uri = os.getenv("REDIRECT_URI", "").strip()
    if env_uri:
        return env_uri
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or "localhost:8000"
    return f"{proto}://{host}/auth/callback"


async def load_user_vault(sid: str, session: Dict[str, Any]) -> Dict[str, Any]:
    if session.get("mode") != "google":
        return get_vault()
    if "cloud_vault" in session:
        return session["cloud_vault"]

    token = await get_valid_access_token(sid, session)
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(
            f"{GOOGLE_DRIVE_API}/files",
            headers={"Authorization": f"Bearer {token}"},
            params={
                "spaces": "appDataFolder",
                "q": "name = '.drivecinema_vault.json' and trashed = false",
                "fields": "files(id)",
                "pageSize": 1,
            },
        )
        files = resp.json().get("files", []) if resp.status_code == 200 else []
        if not files:
            session["cloud_vault"] = {}
            session["cloud_vault_file_id"] = None
            return session["cloud_vault"]

        fid = files[0]["id"]
        session["cloud_vault_file_id"] = fid
        dl = await client.get(
            f"{GOOGLE_DRIVE_API}/files/{fid}",
            headers={"Authorization": f"Bearer {token}"},
            params={"alt": "media"},
        )
        try:
            session["cloud_vault"] = dl.json() if dl.status_code == 200 else {}
        except Exception:
            session["cloud_vault"] = {}
        return session["cloud_vault"]


async def save_user_vault(sid: str, session: Dict[str, Any], vault: Dict[str, Any]) -> None:
    if session.get("mode") != "google":
        save_vault(vault)
        return

    session["cloud_vault"] = vault
    token = await get_valid_access_token(sid, session)
    payload = json.dumps(vault, ensure_ascii=False).encode("utf-8")
    fid = session.get("cloud_vault_file_id")

    async with httpx.AsyncClient(timeout=20.0) as client:
        if fid:
            await client.patch(
                f"{GOOGLE_UPLOAD_API}/{fid}",
                params={"uploadType": "media"},
                headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
                content=payload,
            )
        else:
            meta = {"name": ".drivecinema_vault.json", "parents": ["appDataFolder"]}
            init_resp = await client.post(
                GOOGLE_UPLOAD_API,
                params={"uploadType": "resumable", "fields": "id"},
                headers={
                    "Authorization": f"Bearer {token}",
                    "Content-Type": "application/json; charset=UTF-8",
                    "X-Upload-Content-Type": "application/json",
                },
                json=meta,
            )
            upload_uri = init_resp.headers.get("Location")
            if upload_uri:
                put_resp = await client.put(
                    upload_uri,
                    headers={"Content-Type": "application/json"},
                    content=payload,
                )
                if put_resp.status_code in (200, 201):
                    session["cloud_vault_file_id"] = put_resp.json().get("id")


def _annotate_folder(folder: Dict[str, Any], unlocked_set: set, vault: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    if vault is None:
        vault = get_vault()
    fid = folder["id"]
    lock_info = vault.get(fid)
    has_pin = lock_info is not None
    is_unlocked = (not has_pin) or (fid in unlocked_set)
    return {
        **folder,
        "space": folder.get("space", "drive"),
        "hasPin": has_pin,
        "isLocked": has_pin and not is_unlocked,
        "pinHint": lock_info.get("hint", "") if lock_info else "",
    }


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------
class CreateFolderReq(BaseModel):
    name: str
    parentId: Optional[str] = None
    space: str = "appDataFolder"  # appDataFolder (Drive App 看不到) | drive (一般雲端硬碟)
    privacy: str = "private"  # private | link
    pin: Optional[str] = None
    pinHint: Optional[str] = ""


class PrivacyUpdateReq(BaseModel):
    mode: str  # private | link | share_email
    email: Optional[str] = None
    role: str = "reader"  # reader | writer


class LockFolderReq(BaseModel):
    pin: Optional[str] = None  # None or empty => remove lock
    currentPin: Optional[str] = None
    hint: Optional[str] = ""


class UnlockFolderReq(BaseModel):
    pin: str


# ---------------------------------------------------------------------------
# Routes: Frontend Entry & Auth
# ---------------------------------------------------------------------------
@app.get("/")
async def index():
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/api/me")
async def api_me(request: Request, response: Response):
    _, session = get_or_create_session(request, response)
    return {
        "authenticated": session["mode"] in ("google", "demo"),
        "mode": session["mode"],
        "user": session["user"],
        "googleConfigured": is_google_configured(),
        "redirectUri": get_redirect_uri(request),
        "unlockedCount": len(session["unlocked_folders"]),
    }


@app.post("/auth/demo")
async def auth_demo(request: Request, response: Response):
    _, session = get_or_create_session(request, response)
    session["mode"] = "demo"
    session["user"] = {
        "name": "劇院體驗帳號",
        "email": "demo@drivecinema.app",
        "picture": "",
    }
    session["unlocked_folders"] = set()
    return {"ok": True, "mode": "demo", "user": session["user"]}


@app.get("/auth/login")
async def auth_login(request: Request):
    if not is_google_configured():
        return RedirectResponse("/?setup=1")

    state = secrets.token_urlsafe(24)
    params = {
        "client_id": GOOGLE_CLIENT_ID,
        "redirect_uri": get_redirect_uri(request),
        "response_type": "code",
        "scope": " ".join(GOOGLE_SCOPES),
        "access_type": "offline",
        "prompt": "consent",
        "state": state,
    }
    url = f"{GOOGLE_AUTH_URL}?{urllib.parse.urlencode(params)}"
    resp = RedirectResponse(url)
    resp.set_cookie("dc_oauth_state", state, httponly=True, samesite="lax", max_age=600)
    return resp


@app.get("/auth/callback")
async def auth_callback(request: Request, code: Optional[str] = None, state: Optional[str] = None, error: Optional[str] = None):
    if error:
        return RedirectResponse(f"/?auth_error={urllib.parse.quote(error)}")
    if not code:
        return RedirectResponse("/?auth_error=missing_code")

    cookie_state = request.cookies.get("dc_oauth_state")
    if not cookie_state or cookie_state != state:
        return RedirectResponse("/?auth_error=invalid_state")

    async with httpx.AsyncClient(timeout=20.0) as client:
        token_resp = await client.post(
            GOOGLE_TOKEN_URL,
            data={
                "code": code,
                "client_id": GOOGLE_CLIENT_ID,
                "client_secret": GOOGLE_CLIENT_SECRET,
                "redirect_uri": get_redirect_uri(request),
                "grant_type": "authorization_code",
            },
        )
        if token_resp.status_code != 200:
            return RedirectResponse("/?auth_error=token_exchange_failed")

        token_data = token_resp.json()
        access_token = token_data["access_token"]
        userinfo_resp = await client.get(
            GOOGLE_USERINFO_URL,
            headers={"Authorization": f"Bearer {access_token}"},
        )
        user_info = userinfo_resp.json() if userinfo_resp.status_code == 200 else {}

    resp = RedirectResponse("/")
    sid, session = get_or_create_session(request, resp)
    session["mode"] = "google"
    session["tokens"] = {
        "access_token": access_token,
        "refresh_token": token_data.get("refresh_token"),
        "expires_at": time.time() + int(token_data.get("expires_in", 3600)),
    }
    session["user"] = {
        "name": user_info.get("name", "Google 使用者"),
        "email": user_info.get("email", ""),
        "picture": user_info.get("picture", ""),
    }
    session["unlocked_folders"] = set()
    persist_google_session(sid, session)
    resp.delete_cookie("dc_oauth_state")
    return resp


@app.post("/auth/logout")
async def auth_logout(request: Request, response: Response):
    sid = request.cookies.get("dc_session")
    if sid:
        SESSIONS.pop(sid, None)
        remove_persisted_session(sid)
    response.delete_cookie("dc_session")
    return {"ok": True}


# ---------------------------------------------------------------------------
# Routes: Folders
# ---------------------------------------------------------------------------
@app.get("/api/folders")
async def list_folders(request: Request, q: Optional[str] = None, space: str = "all"):
    sid, session = get_or_create_session(request)
    vault = await load_user_vault(sid, session)
    if session["mode"] == "demo":
        folders = DEMO_STATE["folders"]
        if space in ("appDataFolder", "drive"):
            folders = [f for f in folders if f.get("space", "drive") == space]
        if q:
            ql = q.lower()
            folders = [f for f in folders if ql in f["name"].lower()]
        return {
            "folders": [_annotate_folder(f, session["unlocked_folders"], vault) for f in folders]
        }

    if session["mode"] != "google":
        raise HTTPException(status_code=401, detail="請先登入")

    token = await get_valid_access_token(sid, session)
    query_parts = ["mimeType = 'application/vnd.google-apps.folder'", "trashed = false"]
    if q:
        safe_q = q.replace("'", "\\'")
        query_parts.append(f"name contains '{safe_q}'")

    target_spaces = ["appDataFolder", "drive"] if space == "all" else [space]
    folders = []

    async with httpx.AsyncClient(timeout=20.0) as client:
        for sp in target_spaces:
            resp = await client.get(
                f"{GOOGLE_DRIVE_API}/files",
                headers={"Authorization": f"Bearer {token}"},
                params={
                    "spaces": sp,
                    "q": " and ".join(query_parts),
                    "orderBy": "modifiedTime desc",
                    "pageSize": 100,
                    "fields": "files(id,name,modifiedTime,shared,webViewLink,permissions(id,type,role,emailAddress,displayName))",
                },
            )
            if resp.status_code != 200:
                continue
            for f in resp.json().get("files", []):
                perms = f.get("permissions", [])
                folders.append(
                    _annotate_folder(
                        {
                            "id": f["id"],
                            "name": f["name"],
                            "space": sp,
                            "modifiedTime": f.get("modifiedTime", ""),
                            "privacy": "private" if sp == "appDataFolder" else _derive_privacy(perms),
                            "webViewLink": "" if sp == "appDataFolder" else f.get("webViewLink", ""),
                        },
                        session["unlocked_folders"],
                        vault,
                    )
                )
    return {"folders": folders}


@app.post("/api/folders")
async def create_folder(req: CreateFolderReq, request: Request):
    name = req.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="資料夾名稱不能為空")

    space = "appDataFolder" if req.space == "appDataFolder" else "drive"
    sid, session = get_or_create_session(request)
    vault = await load_user_vault(sid, session)

    if session["mode"] == "demo":
        fid = f"demo-folder-{secrets.token_hex(4)}"
        perms = [
            {"id": "owner", "type": "user", "role": "owner", "emailAddress": "demo@drivecinema.app", "displayName": "你（擁有者）"}
        ]
        if space == "drive" and req.privacy == "link":
            perms.append({"id": "anyoneWithLink", "type": "anyone", "role": "reader", "displayName": "知道連結的任何人"})
        folder = {
            "id": fid,
            "name": name,
            "space": space,
            "modifiedTime": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "privacy": "private" if space == "appDataFolder" else (req.privacy if req.privacy in ("private", "link") else "private"),
            "webViewLink": "" if space == "appDataFolder" else f"https://drive.google.com/drive/folders/{fid}",
            "permissions": perms,
        }
        DEMO_STATE["folders"].insert(0, folder)
        if req.pin and req.pin.strip():
            salt, h = hash_pin(req.pin.strip())
            vault[fid] = {"salt": salt, "hash": h, "hint": (req.pinHint or "").strip()}
            await save_user_vault(sid, session, vault)
            session["unlocked_folders"].add(fid)
        return {"folder": _annotate_folder(folder, session["unlocked_folders"], vault)}

    if session["mode"] != "google":
        raise HTTPException(status_code=401, detail="請先登入")

    token = await get_valid_access_token(sid, session)
    body: Dict[str, Any] = {
        "name": name,
        "mimeType": "application/vnd.google-apps.folder",
    }
    if space == "appDataFolder":
        body["parents"] = [req.parentId or "appDataFolder"]
    elif req.parentId:
        body["parents"] = [req.parentId]

    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.post(
            f"{GOOGLE_DRIVE_API}/files",
            headers={"Authorization": f"Bearer {token}"},
            params={"fields": "id,name,modifiedTime,webViewLink"},
            json=body,
        )
        if resp.status_code not in (200, 201):
            raise HTTPException(status_code=resp.status_code, detail=f"建立資料夾失敗：{resp.text}")
        created = resp.json()
        fid = created["id"]

        if space == "drive" and req.privacy == "link":
            await client.post(
                f"{GOOGLE_DRIVE_API}/files/{fid}/permissions",
                headers={"Authorization": f"Bearer {token}"},
                json={"type": "anyone", "role": "reader"},
            )

    if req.pin and req.pin.strip():
        salt, h = hash_pin(req.pin.strip())
        vault[fid] = {"salt": salt, "hash": h, "hint": (req.pinHint or "").strip()}
        await save_user_vault(sid, session, vault)
        session["unlocked_folders"].add(fid)

    folder_obj = {
        "id": fid,
        "name": created["name"],
        "space": space,
        "modifiedTime": created.get("modifiedTime", ""),
        "privacy": "private" if space == "appDataFolder" else ("link" if req.privacy == "link" else "private"),
        "webViewLink": "" if space == "appDataFolder" else created.get("webViewLink", ""),
    }
    return {"folder": _annotate_folder(folder_obj, session["unlocked_folders"], vault)}


@app.delete("/api/folders/{folder_id}")
async def delete_folder(folder_id: str, request: Request, space: str = "drive"):
    sid, session = get_or_create_session(request)
    vault = await load_user_vault(sid, session)
    if session["mode"] == "demo":
        DEMO_STATE["folders"] = [f for f in DEMO_STATE["folders"] if f["id"] != folder_id]
        DEMO_STATE["videos"] = [v for v in DEMO_STATE["videos"] if v["folderId"] != folder_id]
        if folder_id in vault:
            del vault[folder_id]
            await save_user_vault(sid, session, vault)
        return {"ok": True}

    if session["mode"] != "google":
        raise HTTPException(status_code=401, detail="請先登入")

    token = await get_valid_access_token(sid, session)
    async with httpx.AsyncClient(timeout=20.0) as client:
        if space == "appDataFolder":
            resp = await client.delete(
                f"{GOOGLE_DRIVE_API}/files/{folder_id}",
                headers={"Authorization": f"Bearer {token}"},
            )
            ok = resp.status_code in (200, 204)
        else:
            resp = await client.patch(
                f"{GOOGLE_DRIVE_API}/files/{folder_id}",
                headers={"Authorization": f"Bearer {token}"},
                json={"trashed": True},
            )
            ok = resp.status_code == 200
    if not ok:
        raise HTTPException(status_code=resp.status_code, detail="刪除資料夾失敗")

    if folder_id in vault:
        del vault[folder_id]
        await save_user_vault(sid, session, vault)
    return {"ok": True}


# ---------------------------------------------------------------------------
# Routes: Folder Privacy (Google Drive Native Permissions)
# ---------------------------------------------------------------------------
@app.get("/api/folders/{folder_id}/permissions")
async def get_folder_permissions(folder_id: str, request: Request):
    sid, session = get_or_create_session(request)
    if session["mode"] == "demo":
        folder = next((f for f in DEMO_STATE["folders"] if f["id"] == folder_id), None)
        if not folder:
            raise HTTPException(status_code=404, detail="找不到資料夾")
        return {
            "privacy": folder["privacy"],
            "webViewLink": folder["webViewLink"],
            "permissions": folder["permissions"],
        }

    if session["mode"] != "google":
        raise HTTPException(status_code=401, detail="請先登入")

    token = await get_valid_access_token(sid, session)
    async with httpx.AsyncClient(timeout=20.0) as client:
        f_resp = await client.get(
            f"{GOOGLE_DRIVE_API}/files/{folder_id}",
            headers={"Authorization": f"Bearer {token}"},
            params={"fields": "id,webViewLink,permissions(id,type,role,emailAddress,displayName)"},
        )
    if f_resp.status_code != 200:
        raise HTTPException(status_code=f_resp.status_code, detail="無法取得權限資訊")

    data = f_resp.json()
    perms = data.get("permissions", [])
    return {
        "privacy": _derive_privacy(perms),
        "webViewLink": data.get("webViewLink", ""),
        "permissions": perms,
    }


@app.patch("/api/folders/{folder_id}/privacy")
async def update_folder_privacy(folder_id: str, req: PrivacyUpdateReq, request: Request):
    sid, session = get_or_create_session(request)
    if session["mode"] == "demo":
        folder = next((f for f in DEMO_STATE["folders"] if f["id"] == folder_id), None)
        if not folder:
            raise HTTPException(status_code=404, detail="找不到資料夾")
        if req.mode == "private":
            folder["permissions"] = [p for p in folder["permissions"] if p["type"] != "anyone"]
        elif req.mode == "link":
            if not any(p["type"] == "anyone" for p in folder["permissions"]):
                folder["permissions"].append(
                    {"id": "anyoneWithLink", "type": "anyone", "role": "reader", "displayName": "知道連結的任何人"}
                )
        elif req.mode == "share_email":
            if not req.email or "@" not in req.email:
                raise HTTPException(status_code=400, detail="請輸入有效的 Email 地址")
            folder["permissions"].append(
                {
                    "id": f"perm-{secrets.token_hex(3)}",
                    "type": "user",
                    "role": req.role,
                    "emailAddress": req.email.strip(),
                    "displayName": req.email.strip(),
                }
            )
        folder["privacy"] = _derive_privacy(folder["permissions"])
        return {
            "privacy": folder["privacy"],
            "webViewLink": folder["webViewLink"],
            "permissions": folder["permissions"],
        }

    if session["mode"] != "google":
        raise HTTPException(status_code=401, detail="請先登入")

    token = await get_valid_access_token(sid, session)
    async with httpx.AsyncClient(timeout=20.0) as client:
        if req.mode == "private":
            p_resp = await client.get(
                f"{GOOGLE_DRIVE_API}/files/{folder_id}/permissions",
                headers={"Authorization": f"Bearer {token}"},
                params={"fields": "permissions(id,type)"},
            )
            for p in p_resp.json().get("permissions", []):
                if p.get("type") == "anyone":
                    await client.delete(
                        f"{GOOGLE_DRIVE_API}/files/{folder_id}/permissions/{p['id']}",
                        headers={"Authorization": f"Bearer {token}"},
                    )
        elif req.mode == "link":
            await client.post(
                f"{GOOGLE_DRIVE_API}/files/{folder_id}/permissions",
                headers={"Authorization": f"Bearer {token}"},
                json={"type": "anyone", "role": "reader"},
            )
        elif req.mode == "share_email":
            if not req.email or "@" not in req.email:
                raise HTTPException(status_code=400, detail="請輸入有效的 Email 地址")
            share_resp = await client.post(
                f"{GOOGLE_DRIVE_API}/files/{folder_id}/permissions",
                headers={"Authorization": f"Bearer {token}"},
                params={"sendNotificationEmail": "true"},
                json={
                    "type": "user",
                    "role": req.role if req.role in ("reader", "writer") else "reader",
                    "emailAddress": req.email.strip(),
                },
            )
            if share_resp.status_code not in (200, 201):
                raise HTTPException(status_code=share_resp.status_code, detail=f"分享失敗：{share_resp.text}")

    return await get_folder_permissions(folder_id, request)


@app.delete("/api/folders/{folder_id}/permissions/{permission_id}")
async def remove_folder_permission(folder_id: str, permission_id: str, request: Request):
    sid, session = get_or_create_session(request)
    if session["mode"] == "demo":
        folder = next((f for f in DEMO_STATE["folders"] if f["id"] == folder_id), None)
        if not folder:
            raise HTTPException(status_code=404, detail="找不到資料夾")
        folder["permissions"] = [p for p in folder["permissions"] if p["id"] != permission_id]
        folder["privacy"] = _derive_privacy(folder["permissions"])
        return await get_folder_permissions(folder_id, request)

    if session["mode"] != "google":
        raise HTTPException(status_code=401, detail="請先登入")

    token = await get_valid_access_token(sid, session)
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.delete(
            f"{GOOGLE_DRIVE_API}/files/{folder_id}/permissions/{permission_id}",
            headers={"Authorization": f"Bearer {token}"},
        )
    if resp.status_code not in (200, 204):
        raise HTTPException(status_code=resp.status_code, detail="無法移除此權限")
    return await get_folder_permissions(folder_id, request)


# ---------------------------------------------------------------------------
# Routes: Web-Side Folder PIN Lock (私密資料夾密碼鎖)
# ---------------------------------------------------------------------------
@app.post("/api/folders/{folder_id}/lock")
async def set_folder_lock(folder_id: str, req: LockFolderReq, request: Request):
    sid, session = get_or_create_session(request)
    if session["mode"] not in ("google", "demo"):
        raise HTTPException(status_code=401, detail="請先登入")

    vault = await load_user_vault(sid, session)
    existing = vault.get(folder_id)

    # If already locked, require current PIN to change or remove
    if existing:
        if not req.currentPin or not verify_pin(req.currentPin, existing["salt"], existing["hash"]):
            raise HTTPException(status_code=403, detail="目前的密碼不正確")

    new_pin = (req.pin or "").strip()
    if not new_pin:
        # Remove lock
        vault.pop(folder_id, None)
        await save_user_vault(sid, session, vault)
        session["unlocked_folders"].discard(folder_id)
        return {"ok": True, "hasPin": False}

    if len(new_pin) < 4:
        raise HTTPException(status_code=400, detail="密碼長度至少需要 4 個字元")

    salt, h = hash_pin(new_pin)
    vault[folder_id] = {"salt": salt, "hash": h, "hint": (req.hint or "").strip()}
    await save_user_vault(sid, session, vault)
    session["unlocked_folders"].add(folder_id)
    return {"ok": True, "hasPin": True}


@app.post("/api/folders/{folder_id}/unlock")
async def unlock_folder(folder_id: str, req: UnlockFolderReq, request: Request):
    sid, session = get_or_create_session(request)
    if session["mode"] not in ("google", "demo"):
        raise HTTPException(status_code=401, detail="請先登入")

    vault = await load_user_vault(sid, session)
    lock_info = vault.get(folder_id)
    if not lock_info:
        return {"ok": True, "unlocked": True}

    if not verify_pin(req.pin.strip(), lock_info["salt"], lock_info["hash"]):
        raise HTTPException(status_code=403, detail="密碼錯誤，請再試一次")

    session["unlocked_folders"].add(folder_id)
    return {"ok": True, "unlocked": True}


@app.post("/api/folders/{folder_id}/relock")
async def relock_folder(folder_id: str, request: Request):
    _, session = get_or_create_session(request)
    session["unlocked_folders"].discard(folder_id)
    return {"ok": True}


@app.post("/api/folders/relock-all")
async def relock_all(request: Request):
    _, session = get_or_create_session(request)
    session["unlocked_folders"].clear()
    return {"ok": True}


# ---------------------------------------------------------------------------
# Routes: Videos Listing, Upload, Delete & Range Streaming
# ---------------------------------------------------------------------------
def _format_drive_video(f: Dict[str, Any], space: str = "drive") -> Dict[str, Any]:
    meta = f.get("videoMediaMetadata") or {}
    return {
        "id": f["id"],
        "name": f["name"],
        "space": space,
        "mimeType": f.get("mimeType", "video/mp4"),
        "size": int(f.get("size", 0)),
        "modifiedTime": f.get("modifiedTime", ""),
        "durationMillis": int(meta.get("durationMillis", 0)) if meta.get("durationMillis") else 0,
        "width": meta.get("width", 0),
        "height": meta.get("height", 0),
        "thumbnailUrl": f"/api/videos/{f['id']}/thumbnail" if f.get("thumbnailLink") else "",
        "streamUrl": f"/api/videos/{f['id']}/stream",
        "embedUrl": "" if space == "appDataFolder" else f"https://drive.google.com/file/d/{f['id']}/preview",
        "parents": f.get("parents", []),
    }


@app.get("/api/folders/{folder_id}/videos")
async def list_folder_videos(folder_id: str, request: Request, space: str = "drive"):
    sid, session = get_or_create_session(request)
    if session["mode"] not in ("google", "demo"):
        raise HTTPException(status_code=401, detail="請先登入")

    vault = await load_user_vault(sid, session)
    if folder_id in vault and folder_id not in session["unlocked_folders"]:
        return JSONResponse(
            status_code=423,
            content={"locked": True, "hint": vault[folder_id].get("hint", ""), "detail": "此私密資料夾已上鎖"},
        )

    if session["mode"] == "demo":
        vids = [v for v in DEMO_STATE["videos"] if v["folderId"] == folder_id]
        return {"videos": vids}

    token = await get_valid_access_token(sid, session)
    sp = "appDataFolder" if space == "appDataFolder" else "drive"
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.get(
            f"{GOOGLE_DRIVE_API}/files",
            headers={"Authorization": f"Bearer {token}"},
            params={
                "spaces": sp,
                "q": f"'{folder_id}' in parents and mimeType contains 'video/' and trashed = false",
                "orderBy": "modifiedTime desc",
                "pageSize": 100,
                "fields": "files(id,name,mimeType,size,modifiedTime,thumbnailLink,videoMediaMetadata,parents)",
            },
        )
    if resp.status_code != 200:
        raise HTTPException(status_code=resp.status_code, detail="讀取影片清單失敗")

    vids = [_format_drive_video(f, sp) for f in resp.json().get("files", [])]
    return {"videos": vids}


@app.get("/api/videos/recent")
async def list_recent_videos(request: Request, q: Optional[str] = None, space: str = "all"):
    sid, session = get_or_create_session(request)
    if session["mode"] not in ("google", "demo"):
        raise HTTPException(status_code=401, detail="請先登入")

    vault = await load_user_vault(sid, session)
    locked_ids = {fid for fid in vault.keys() if fid not in session["unlocked_folders"]}

    if session["mode"] == "demo":
        vids = [v for v in DEMO_STATE["videos"] if v["folderId"] not in locked_ids]
        if space in ("appDataFolder", "drive"):
            vids = [v for v in vids if v.get("space", "drive") == space]
        if q:
            ql = q.lower()
            vids = [v for v in vids if ql in v["name"].lower()]
        return {"videos": vids}

    token = await get_valid_access_token(sid, session)
    query_parts = ["mimeType contains 'video/'", "trashed = false"]
    if q:
        safe_q = q.replace("'", "\\'")
        query_parts.append(f"name contains '{safe_q}'")

    target_spaces = ["appDataFolder", "drive"] if space == "all" else [space]
    vids = []
    async with httpx.AsyncClient(timeout=20.0) as client:
        for sp in target_spaces:
            resp = await client.get(
                f"{GOOGLE_DRIVE_API}/files",
                headers={"Authorization": f"Bearer {token}"},
                params={
                    "spaces": sp,
                    "q": " and ".join(query_parts),
                    "orderBy": "modifiedTime desc",
                    "pageSize": 40,
                    "fields": "files(id,name,mimeType,size,modifiedTime,thumbnailLink,videoMediaMetadata,parents)",
                },
            )
            if resp.status_code != 200:
                continue
            for f in resp.json().get("files", []):
                parents = set(f.get("parents", []))
                if parents & locked_ids:
                    continue
                vids.append(_format_drive_video(f, sp))
    return {"videos": vids}


@app.post("/api/folders/{folder_id}/upload")
async def upload_video(folder_id: str, request: Request, file: UploadFile = File(...), space: str = "drive"):
    sid, session = get_or_create_session(request)
    if session["mode"] not in ("google", "demo"):
        raise HTTPException(status_code=401, detail="請先登入")

    vault = await load_user_vault(sid, session)
    if folder_id in vault and folder_id not in session["unlocked_folders"]:
        raise HTTPException(status_code=423, detail="請先解鎖資料夾再上傳影片")

    filename = file.filename or "untitled.mp4"
    mime_type = file.content_type or mimetypes.guess_type(filename)[0] or "video/mp4"
    sp = "appDataFolder" if space == "appDataFolder" else "drive"

    # Demo mode: save locally so user can immediately play their own dragged video!
    if session["mode"] == "demo":
        folder = next((f for f in DEMO_STATE["folders"] if f["id"] == folder_id), None)
        vid_space = folder.get("space", sp) if folder else sp
        vid_id = f"demo-local-{secrets.token_hex(4)}"
        safe_ext = Path(filename).suffix or ".mp4"
        dest = DEMO_UPLOADS_DIR / f"{vid_id}{safe_ext}"
        total_size = 0
        with dest.open("wb") as out:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                out.write(chunk)
                total_size += len(chunk)

        vid_obj = {
            "id": vid_id,
            "folderId": folder_id,
            "space": vid_space,
            "name": filename,
            "mimeType": mime_type,
            "size": total_size,
            "modifiedTime": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "durationMillis": 0,
            "width": 0,
            "height": 0,
            "thumbnailUrl": "",
            "streamUrl": f"/api/videos/{vid_id}/stream",
            "localPath": str(dest),
        }
        DEMO_STATE["videos"].insert(0, vid_obj)
        return {"video": vid_obj}

    # Google Drive Resumable Upload (chunked streaming)
    token = await get_valid_access_token(sid, session)
    metadata = {"name": filename, "parents": [folder_id]}

    async with httpx.AsyncClient(timeout=None) as client:
        init_resp = await client.post(
            GOOGLE_UPLOAD_API,
            params={"uploadType": "resumable", "fields": "id,name,mimeType,size,modifiedTime,thumbnailLink,videoMediaMetadata,parents"},
            headers={
                "Authorization": f"Bearer {token}",
                "Content-Type": "application/json; charset=UTF-8",
                "X-Upload-Content-Type": mime_type,
            },
            json=metadata,
        )
        if init_resp.status_code not in (200, 201):
            raise HTTPException(status_code=init_resp.status_code, detail=f"初始化上傳失敗：{init_resp.text}")

        upload_uri = init_resp.headers.get("Location")
        if not upload_uri:
            raise HTTPException(status_code=500, detail="Google Drive 未回傳續傳網址")

        # Stream file chunks to Google Drive resumable upload URI
        async def file_chunk_generator():
            while True:
                chunk = await file.read(2 * 1024 * 1024)
                if not chunk:
                    break
                yield chunk

        put_resp = await client.put(
            upload_uri,
            headers={"Content-Type": mime_type},
            content=file_chunk_generator(),
        )
        if put_resp.status_code not in (200, 201):
            raise HTTPException(status_code=put_resp.status_code, detail=f"上傳影片失敗：{put_resp.text}")

        created = put_resp.json()
        return {"video": _format_drive_video(created, sp)}


@app.delete("/api/videos/{file_id}")
async def delete_video(file_id: str, request: Request, space: str = "drive"):
    sid, session = get_or_create_session(request)
    if session["mode"] == "demo":
        DEMO_STATE["videos"] = [v for v in DEMO_STATE["videos"] if v["id"] != file_id]
        return {"ok": True}

    if session["mode"] != "google":
        raise HTTPException(status_code=401, detail="請先登入")

    token = await get_valid_access_token(sid, session)
    async with httpx.AsyncClient(timeout=20.0) as client:
        if space == "appDataFolder":
            resp = await client.delete(
                f"{GOOGLE_DRIVE_API}/files/{file_id}",
                headers={"Authorization": f"Bearer {token}"},
            )
            ok = resp.status_code in (200, 204)
        else:
            resp = await client.patch(
                f"{GOOGLE_DRIVE_API}/files/{file_id}",
                headers={"Authorization": f"Bearer {token}"},
                json={"trashed": True},
            )
            ok = resp.status_code == 200
    if not ok:
        raise HTTPException(status_code=resp.status_code, detail="無法移除影片")
    return {"ok": True}


@app.get("/api/videos/{file_id}/thumbnail")
async def video_thumbnail(file_id: str, request: Request):
    sid, session = get_or_create_session(request)
    if session["mode"] != "google":
        raise HTTPException(status_code=404, detail="No thumbnail")

    token = await get_valid_access_token(sid, session)
    async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
        meta_resp = await client.get(
            f"{GOOGLE_DRIVE_API}/files/{file_id}",
            headers={"Authorization": f"Bearer {token}"},
            params={"fields": "thumbnailLink"},
        )
        thumb_url = meta_resp.json().get("thumbnailLink")
        if not thumb_url:
            raise HTTPException(status_code=404, detail="無縮圖")

        # Request higher-res thumbnail (w640)
        thumb_url = thumb_url.replace("=s220", "=s640")
        img_resp = await client.get(thumb_url, headers={"Authorization": f"Bearer {token}"})
        if img_resp.status_code != 200:
            raise HTTPException(status_code=404, detail="縮圖載入失敗")
        return Response(
            content=img_resp.content,
            media_type=img_resp.headers.get("content-type", "image/jpeg"),
            headers={"Cache-Control": "private, max-age=3600"},
        )


@app.get("/api/videos/{file_id}/stream")
async def stream_video(file_id: str, request: Request):
    sid, session = get_or_create_session(request)
    if session["mode"] not in ("google", "demo"):
        raise HTTPException(status_code=401, detail="請先登入")

    range_header = request.headers.get("range")

    # Demo mode local uploaded file streaming with Range support
    if session["mode"] == "demo":
        vid = next((v for v in DEMO_STATE["videos"] if v["id"] == file_id), None)
        if not vid or not vid.get("localPath"):
            raise HTTPException(status_code=404, detail="找不到影片")
        path = Path(vid["localPath"])
        if not path.exists():
            raise HTTPException(status_code=404, detail="檔案不存在")
        file_size = path.stat().st_size
        start = 0
        end = file_size - 1
        status_code = 200
        if range_header and range_header.startswith("bytes="):
            parts = range_header.replace("bytes=", "").split("-")
            start = int(parts[0]) if parts[0] else 0
            end = int(parts[1]) if len(parts) > 1 and parts[1] else file_size - 1
            end = min(end, file_size - 1)
            status_code = 206

        length = end - start + 1

        def iter_local():
            with path.open("rb") as f:
                f.seek(start)
                remaining = length
                while remaining > 0:
                    data = f.read(min(512 * 1024, remaining))
                    if not data:
                        break
                    remaining -= len(data)
                    yield data

        headers = {
            "Accept-Ranges": "bytes",
            "Content-Length": str(length),
        }
        if status_code == 206:
            headers["Content-Range"] = f"bytes {start}-{end}/{file_size}"
        return StreamingResponse(
            iter_local(),
            status_code=status_code,
            media_type=vid.get("mimeType", "video/mp4"),
            headers=headers,
        )

    # Google Drive streaming proxy with full HTTP Range support
    token = await get_valid_access_token(sid, session)
    req_headers = {"Authorization": f"Bearer {token}"}
    if range_header:
        req_headers["Range"] = range_header

    client = httpx.AsyncClient(timeout=None, follow_redirects=True)
    drive_req = client.build_request(
        "GET",
        f"{GOOGLE_DRIVE_API}/files/{file_id}",
        params={"alt": "media"},
        headers=req_headers,
    )
    drive_resp = await client.send(drive_req, stream=True)

    if drive_resp.status_code not in (200, 206):
        await drive_resp.aclose()
        await client.aclose()
        raise HTTPException(status_code=drive_resp.status_code, detail="串流影片失敗")

    resp_headers = {"Accept-Ranges": "bytes"}
    for h in ("content-length", "content-range", "content-type"):
        if h in drive_resp.headers:
            resp_headers[h.title()] = drive_resp.headers[h]

    async def stream_generator():
        try:
            async for chunk in drive_resp.aiter_bytes(chunk_size=256 * 1024):
                yield chunk
        finally:
            await drive_resp.aclose()
            await client.aclose()

    return StreamingResponse(
        stream_generator(),
        status_code=drive_resp.status_code,
        media_type=drive_resp.headers.get("content-type", "video/mp4"),
        headers=resp_headers,
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app:app",
        host=os.getenv("HOST", "127.0.0.1"),
        port=int(os.getenv("PORT", "8000")),
        reload=True,
    )

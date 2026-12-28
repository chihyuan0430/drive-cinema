# DriveCinema — Google 雲端私人劇院

把你的 Google 雲端硬碟變成專屬 **Netflix 風格私人劇院**：支援建立資料夾、管理 Google 雲端原生隱私權限、網頁端私密資料夾密碼鎖、拖曳上傳影片，以及線上分段串流播放。

## 功能特色

- **Netflix 深色劇院介面**：Hero 大片看板、繼續觀看進度條、卡片式資料夾與影片瀏覽。
- **Google 雲端硬碟原生整合**：使用 OAuth 2.0 登入你自己的 Google 帳號，所有檔案皆保留在你自己的雲端硬碟。
- **雙重隱私防護**：
  - **Google 雲端權限**：一鍵切換「僅限自己（私人）」或「知道連結的人可看」，也可指定 Gmail 帳號分享與移除權限。
  - **網頁私密密碼鎖**：使用 `PBKDF2-HMAC-SHA256` 加密儲存在本機 `data/vault.json`，上鎖後影片會自動從首頁隱藏，並支援「一鍵上鎖」按鈕。
- **拖曳上傳影片**：將影片拖進視窗或資料夾即可自動採用 Google Drive 續傳 API（Resumable Upload）上傳，並顯示即時進度條。
- **雙模式劇院播放器**：
  - **自訂劇院串流**：後端支援 HTTP `Range` 分段串流，可即時拖曳進度條、調整播放倍速、子母畫面、記憶上次觀看位置。
  - **Google 原生播放器**：若遇到 MKV / MOV 等特殊格式，可一鍵切換為 Google 轉碼播放器。
- **免設定展示模式（Demo Mode）**：尚未設定 Google 憑證前，可先點「體驗展示模式」完整試用介面、私密密碼鎖（預設密碼 `1234`）、拖曳上傳與線上播放。

## 快速啟動

1. 直接雙擊專案內的 `start.bat`（或於終端機執行 `uvicorn app:app --host 127.0.0.1 --port 8000`）。
2. 在瀏覽器開啟：<http://localhost:8000>

## 連接你自己的 Google 雲端硬碟（免費，約 3 分鐘）

1. 前往 [Google Cloud Console](https://console.cloud.google.com/apis/library/drive.googleapis.com)，建立一個新專案並啟用 **Google Drive API**。
2. 在左側 **OAuth 同意畫面** 選擇「外部（External）」，填寫基本名稱後，在「測試使用者（Test users）」加入你自己的 Gmail 帳號（個人自用不需提交公開審查，完全免費）。
3. 前往 **憑證 → 建立憑證 → OAuth 用戶端 ID**：
   - 應用程式類型選擇 **網頁應用程式**
   - 在 **已授權的重新導向 URI** 加入：`http://localhost:8000/auth/callback`
4. 複製 `.env.example` 並改名為 `.env`，填入剛剛取得的 `GOOGLE_CLIENT_ID` 與 `GOOGLE_CLIENT_SECRET`：
   ```env
   GOOGLE_CLIENT_ID=你的_Client_ID
   GOOGLE_CLIENT_SECRET=你的_Client_Secret
   REDIRECT_URI=http://localhost:8000/auth/callback
   ```
5. 重新啟動 `start.bat`，回到 <http://localhost:8000> 點選「登入 Google 雲端硬碟」即可使用！

@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo   DriveCinema - Google 雲端劇院啟動中...
echo   請在瀏覽器開啟：http://localhost:8000
echo ============================================
".venv\Scripts\python.exe" -m uvicorn app:app --host 127.0.0.1 --port 8000 --reload
pause

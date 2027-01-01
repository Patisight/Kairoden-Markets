@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
echo [Kairoden Markets] Starting local workbench...
call npm run dev
if errorlevel 1 (
  echo [ERROR] Launch failed. Ensure dependencies are installed via "npm install".
  pause
  exit /b 1
)

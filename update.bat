@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
echo [Kairoden Markets] Checking and applying channel-verified update...
node scripts/updater.mjs --apply %*
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo [ERROR] Update failed or was refused (exit code %RC%).
  pause
  exit /b %RC%
)
echo [Kairoden Markets] Update step finished. Run "npm install && npm run build" before restarting.
pause
exit /b 0

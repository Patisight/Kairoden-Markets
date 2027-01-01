@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
echo [Kairoden Markets] Preparing desktop runtime...
node scripts/ensure-electron.mjs
if errorlevel 1 (
  echo [ERROR] Electron runtime setup failed.
  pause
  exit /b 1
)
node scripts/sqlite-abi.mjs electron
if errorlevel 1 (
  echo [ERROR] SQLite ABI alignment failed.
  pause
  exit /b 1
)
if not exist "out\main\index.js" (
  echo [Kairoden Markets] Building desktop bundle...
  call npm run build
  if errorlevel 1 (
    echo [ERROR] Build failed.
    pause
    exit /b 1
  )
)
echo [Kairoden Markets] Launching native desktop app...
call npm run start
if errorlevel 1 (
  echo [ERROR] Launch failed. Ensure dependencies are installed via "npm install".
  pause
  exit /b 1
)

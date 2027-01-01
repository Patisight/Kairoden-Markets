@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
echo [Kairoden Markets] Preparing Web Mode (no Electron download required)...
node scripts/sqlite-abi.mjs node
if errorlevel 1 (
  echo [ERROR] SQLite Node ABI alignment failed.
  pause
  exit /b 1
)
if not exist "out\renderer\index.html" (
  echo [Kairoden Markets] Building web UI bundle...
  call npm run build
  if errorlevel 1 (
    echo [ERROR] Build failed.
    pause
    exit /b 1
  )
)
echo [Kairoden Markets] Starting local web workbench on http://127.0.0.1:8010 ...
call npx tsx src/server/cli.ts --open
if errorlevel 1 (
  echo [ERROR] Web workbench failed to start. Ensure dependencies are installed via "npm install".
  pause
  exit /b 1
)

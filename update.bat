@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
for /f "delims=" %%H in ('git rev-parse HEAD 2^>nul') do set "BEFORE=%%H"
echo [Kairoden Markets] Checking and applying channel-verified update...
node scripts/updater.mjs --apply %*
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo [ERROR] Update failed or was refused (exit code %RC%).
  pause
  exit /b %RC%
)
for /f "delims=" %%H in ('git rev-parse HEAD 2^>nul') do set "AFTER=%%H"
if not "%BEFORE%"=="" if not "%AFTER%"=="" if not "%BEFORE%"=="%AFTER%" (
  echo [Kairoden Markets] New version checked out (%BEFORE:~0,7% -^> %AFTER:~0,7%). Reinstalling dependencies and rebuilding...
  if exist "package-lock.json" (
    call npm ci
  ) else (
    call npm install
  )
  if errorlevel 1 (
    echo [ERROR] Dependency install failed.
    pause
    exit /b 1
  )
  call npm run build
  if errorlevel 1 (
    echo [ERROR] Build failed.
    pause
    exit /b 1
  )
  echo [Kairoden Markets] Update complete! Restart via start.bat (desktop) or start-web.bat (web).
) else (
  echo [Kairoden Markets] Already up to date.
)
pause
exit /b 0

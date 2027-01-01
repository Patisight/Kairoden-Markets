#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
BEFORE="$(git rev-parse HEAD 2>/dev/null || true)"
echo "[Kairoden Markets] Checking and applying channel-verified update..."
node scripts/updater.mjs --apply "$@"
AFTER="$(git rev-parse HEAD 2>/dev/null || true)"
if [[ -n "$BEFORE" && -n "$AFTER" && "$BEFORE" != "$AFTER" ]]; then
  echo "[Kairoden Markets] New version checked out (${BEFORE:0:7} -> ${AFTER:0:7}). Reinstalling dependencies and rebuilding..."
  if [[ -f "package-lock.json" ]]; then
    npm ci
  else
    npm install
  fi
  npm run build
  echo "[Kairoden Markets] Update complete! Restart via ./start.sh (desktop) or ./start-web.sh (web)."
else
  echo "[Kairoden Markets] Already up to date."
fi

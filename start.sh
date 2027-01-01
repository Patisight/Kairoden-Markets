#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
echo "[Kairoden Markets] Preparing desktop runtime..."
node scripts/ensure-electron.mjs
node scripts/sqlite-abi.mjs electron
if [[ ! -f "out/main/index.js" ]]; then
  echo "[Kairoden Markets] Building desktop bundle..."
  npm run build
fi
echo "[Kairoden Markets] Launching native desktop app..."
npm run start

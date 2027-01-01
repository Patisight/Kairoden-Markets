#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
echo "[Kairoden Markets] Preparing Web Mode (no Electron download required)..."
if [[ ! -f "out/renderer/index.html" ]]; then
  echo "[Kairoden Markets] Building web UI bundle..."
  npm run build
fi
echo "[Kairoden Markets] Starting local web workbench on http://127.0.0.1:8010 ..."
exec npx tsx src/server/cli.ts --open

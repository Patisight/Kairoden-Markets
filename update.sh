#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
echo "[Kairoden Markets] Checking and applying channel-verified update..."
node scripts/updater.mjs --apply "$@"
echo "[Kairoden Markets] Update step finished. Run 'npm install && npm run build' before restarting."

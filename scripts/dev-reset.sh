#!/usr/bin/env bash
# Re-seed and start the development app only when its ports are available.
set -euo pipefail
cd "$(dirname "$0")/.."
command -v lsof >/dev/null || { echo "Cannot verify port availability (lsof missing)." >&2; exit 1; }
for port in "${PORT:-3000}" 5173; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "[dev-reset] Port $port is busy. No changes made." >&2
    exit 1
  fi
done
npm run db:seed
exec npm run dev

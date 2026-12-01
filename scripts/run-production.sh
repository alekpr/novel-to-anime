#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

cd "$PROJECT_DIR"
mkdir -p data/logs

if [[ ! -f dist/server.js || ! -f web/dist/index.html ]]; then
  echo "Production build is missing. Run npm run service:install again." >&2
  exit 78
fi

exec node dist/server.js

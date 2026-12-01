#!/usr/bin/env bash
set -euo pipefail

LABEL="com.alekpr.novel-to-anime"
DOMAIN="gui/$(id -u)"
URL="http://127.0.0.1:4101/api/health"

if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
  echo "service: loaded"
else
  echo "service: not loaded"
fi

if response="$(curl --silent --show-error --fail --max-time 5 "$URL" 2>/dev/null)"; then
  echo "url: http://127.0.0.1:4101"
  echo "health: $response"
else
  echo "health: unavailable"
  exit 1
fi

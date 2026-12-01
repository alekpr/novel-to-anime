#!/usr/bin/env bash
set -euo pipefail

LABEL="com.alekpr.novel-to-anime"
PLIST_PATH="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
if [[ -f "$PLIST_PATH" ]]; then
  rm "$PLIST_PATH"
fi

echo "Uninstalled $LABEL. Project data and logs were not removed."

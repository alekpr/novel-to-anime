#!/usr/bin/env bash
set -euo pipefail

LABEL="com.alekpr.novel-to-anime"
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
AGENT_DIR="$HOME/Library/LaunchAgents"
PLIST_PATH="$AGENT_DIR/$LABEL.plist"
LOG_DIR="$PROJECT_DIR/data/logs"
DOMAIN="gui/$(id -u)"

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
cd "$PROJECT_DIR"

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "Node.js and npm are required." >&2
  exit 1
fi

if command -v brew >/dev/null 2>&1; then
  if ! brew services list 2>/dev/null | grep -E '^mongodb-community(@[^[:space:]]+)?[[:space:]]+started' >/dev/null; then
    echo "MongoDB is not running as a Homebrew service." >&2
    echo "Start the installed version with: brew services start mongodb-community@4.4" >&2
    exit 1
  fi
fi

[[ -d node_modules ]] || npm ci
[[ -d web/node_modules ]] || npm ci --prefix web
npm run build
npm link

mkdir -p "$AGENT_DIR" "$LOG_DIR"

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$PROJECT_DIR/scripts/run-production.sh</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$PROJECT_DIR</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>StandardOutPath</key>
  <string>$LOG_DIR/service.out.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR/service.err.log</string>
</dict>
</plist>
EOF

chmod 600 "$PLIST_PATH"
chmod +x "$PROJECT_DIR/scripts/run-production.sh"
plutil -lint "$PLIST_PATH"

launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
launchctl bootstrap "$DOMAIN" "$PLIST_PATH"
launchctl kickstart -k "$DOMAIN/$LABEL"

echo "Installed $LABEL"
echo "Application URL: http://127.0.0.1:4101"
echo "CLI: $(command -v novel-anime)"

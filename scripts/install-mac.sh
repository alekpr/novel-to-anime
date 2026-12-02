#!/bin/bash
# Copy this file to the new Mac and run it from Terminal with /bin/bash.
set -euo pipefail

repo='https://github.com/alekpr/novel-to-anime.git'
branch='jen-dev'
install_dir="$HOME/Projects/novel-to-anime-team-dev2"
mongo_formula='mongodb-community@7.0'
app_url='http://localhost:3101'

fail() {
  printf '\n%s\n' "$*" >&2
  exit 1
}

[[ "$(uname -s)" == Darwin ]] || fail 'สคริปต์นี้ใช้บน macOS'
[[ "$(id -u)" != 0 ]] || fail 'เปิด Terminal ในบัญชีที่ใช้งาน Mac แล้วรันสคริปต์โดยไม่ใส่ sudo'
launchctl print "gui/$(id -u)" >/dev/null 2>&1 || fail 'กรุณาล็อกอินเข้า macOS แล้วรันจาก Terminal'

case "$(uname -m)" in
  arm64) brew_bin=/opt/homebrew/bin/brew ;;
  x86_64) brew_bin=/usr/local/bin/brew ;;
  *) fail 'ไม่รู้จักสถาปัตยกรรมของ Mac เครื่องนี้' ;;
esac

printf '\n[1/4] เตรียม Homebrew และเครื่องมือของ Apple\n'
if [[ ! -x "$brew_bin" ]]; then
  if command -v brew >/dev/null 2>&1; then
    brew_bin="$(command -v brew)"
  else
    installer="$(mktemp -t novel-to-anime-homebrew)"
    trap 'rm -f "$installer"' EXIT
    curl --proto '=https' -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh -o "$installer"
    /bin/bash "$installer"
    rm -f "$installer"
    trap - EXIT
  fi
fi
[[ -x "$brew_bin" ]] || fail 'ติดตั้ง Homebrew ไม่สำเร็จ กรุณาตรวจข้อความด้านบนแล้วรันสคริปต์อีกครั้ง'
eval "$("$brew_bin" shellenv bash)"
xcode-select --print-path >/dev/null 2>&1 ||
  fail 'กรุณารัน xcode-select --install แล้วรอให้ติดตั้งเสร็จก่อนรันสคริปต์อีกครั้ง'

formula_installed() {
  brew list --versions --formula "$1" 2>/dev/null | grep -q .
}

printf '\n[2/4] ติดตั้ง Node.js, FFmpeg, MongoDB และ Chrome\n'
formula_installed node@24 || brew install node@24
formula_installed ffmpeg || brew install ffmpeg
if ! formula_installed "$mongo_formula"; then
  brew tap mongodb/brew
  brew trust mongodb/brew
  brew install "$mongo_formula"
fi
if [[ ! -d '/Applications/Google Chrome.app' && ! -d "$HOME/Applications/Google Chrome.app" ]]; then
  brew list --cask google-chrome >/dev/null 2>&1 || brew install --cask google-chrome
fi
export PATH="$(brew --prefix node@24)/bin:$PATH"

printf '\n[3/4] ดึง branch %s และติดตั้งแอป\n' "$branch"
if [[ -e "$install_dir" || -L "$install_dir" ]]; then
  [[ -d "$install_dir/.git" ]] || fail "พบโฟลเดอร์เดิมที่ $install_dir กรุณาเปลี่ยนชื่อโฟลเดอร์ก่อนรันอีกครั้ง"
  [[ "$(git -C "$install_dir" remote get-url origin)" == "$repo" &&
     "$(git -C "$install_dir" branch --show-current)" == "$branch" ]] ||
    fail "โฟลเดอร์ $install_dir ต้องเป็น repo และ branch ที่ระบุ"
  [[ -z "$(git -C "$install_dir" status --porcelain)" ]] ||
    fail "พบไฟล์ที่กำลังแก้ไขใน $install_dir กรุณาตรวจการแก้ไขก่อนรันอีกครั้ง"
else
  repo_git=(git)
  if ! GIT_TERMINAL_PROMPT=0 git ls-remote --exit-code "$repo" "refs/heads/$branch" >/dev/null 2>&1; then
    printf 'กรุณาเข้าสู่ GitHub ด้วยบัญชีที่เข้าถึงโปรเจกต์นี้ได้\n'
    formula_installed gh || brew install gh
    gh auth status --hostname github.com >/dev/null 2>&1 ||
      gh auth login --hostname github.com --git-protocol https --web
    repo_git+=( -c credential.helper= -c 'credential.helper=!gh auth git-credential' )
  fi
  mkdir -p "$(dirname "$install_dir")"
  "${repo_git[@]}" clone --branch "$branch" --single-branch "$repo" "$install_dir"
fi

cd "$install_dir"
if [[ ! -e .env && ! -L .env ]]; then
  (
    umask 077
    set -C
    {
      sed 's/^PORT=3000$/PORT=3101/' .env.example
      printf '\nFFMPEG_PATH=%s\n' "$(command -v ffmpeg)"
    } > .env
  )
fi
npm ci --include=dev
npm ci --include=dev --prefix web
npm run build

printf '\n[4/4] ตั้งให้ MongoDB และแอปเริ่มเองหลังล็อกอิน\n'
brew services start "$mongo_formula"
mongo_uri='mongodb://127.0.0.1:27017/admin?serverSelectionTimeoutMS=1000'
for ((attempt = 0; attempt < 30; attempt++)); do
  if mongosh "$mongo_uri" --quiet --eval 'quit(db.runCommand({ ping: 1 }).ok === 1 ? 0 : 1)' >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
((attempt < 30)) || fail 'MongoDB ยังไม่พร้อม กรุณาตรวจ brew services list แล้วรันอีกครั้ง'
npm run service:install

printf '\nเปิดแอปใน Chrome ที่ %s\n' "$app_url"
printf 'ไฟล์ตั้งค่า AI อยู่ที่ %s/.env\n' "$install_dir"
printf 'ตั้งค่า RunningHub ได้ใน Settings → Setup RunningHub\n'

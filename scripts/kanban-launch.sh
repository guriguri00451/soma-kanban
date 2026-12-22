#!/bin/bash
# dev サーバを起動し、使い捨ての起動コード付き URL をブラウザで開く。
# 既に起動中ならコードは再取得できないので、そのまま開く。新しいコードが要るときは --restart。
set -u

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="$HOME/Library/Logs/soma-kanban"
LOG_FILE="$LOG_DIR/dev.log"
SERVER_PORT=4317
WEB_URL="http://localhost:5173/"
STARTUP_TIMEOUT_SEC=30

# .app / launchd から起動されると PATH が最小限で node が見つからないため
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1
fi

mkdir -p "$LOG_DIR"

is_running() { lsof -tiTCP:"$SERVER_PORT" -sTCP:LISTEN >/dev/null 2>&1; }

stop_server() {
  # 再起動・終了すると PTY セッションも終了する
  pkill -f "$REPO_DIR/node_modules/.bin/vite" 2>/dev/null
  pkill -f "$REPO_DIR/node_modules/.bin/tsx" 2>/dev/null
  lsof -tiTCP:"$SERVER_PORT" -sTCP:LISTEN | xargs kill 2>/dev/null
}

if [ "${1:-}" = "--stop" ]; then
  stop_server
  exit 0
fi

if [ "${1:-}" = "--restart" ] && is_running; then
  stop_server
  sleep 2
fi

if is_running; then
  open "$WEB_URL"
  exit 0
fi

cd "$REPO_DIR" || exit 1
: > "$LOG_FILE"
nohup npm run dev >"$LOG_FILE" 2>&1 &

for _ in $(seq 1 "$STARTUP_TIMEOUT_SEC"); do
  url="$(grep -o 'http://localhost:5173/#code=[0-9a-f]*' "$LOG_FILE" | head -1)"
  if [ -n "$url" ]; then
    open "$url"
    exit 0
  fi
  sleep 1
done

osascript -e 'display notification "起動に失敗しました。ログを確認してください" with title "soma-kanban"' 2>/dev/null
echo "startup timed out. see $LOG_FILE" >&2
exit 1

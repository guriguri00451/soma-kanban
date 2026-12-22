#!/bin/bash
# ~/Applications/Kanban.app を生成する。リポジトリを移動したら再実行する。
# stay-open アプリにして Dock に常駐させ、終了(⌘Q / Dock の終了)時にサーバも止める。
set -eu

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="$HOME/Applications/Kanban.app"
SCRIPT_FILE="$(mktemp -t kanban-applet).applescript"

chmod +x "$REPO_DIR/scripts/kanban-launch.sh"
cat > "$SCRIPT_FILE" <<APPLESCRIPT
property launcher : "$REPO_DIR/scripts/kanban-launch.sh"

on run
	do shell script quoted form of launcher & " > /dev/null 2>&1 &"
end run

on idle
	return 30
end idle

on quit
	do shell script quoted form of launcher & " --stop"
	continue quit
end quit
APPLESCRIPT

rm -rf "$APP_DIR"
mkdir -p "$(dirname "$APP_DIR")"
osacompile -s -o "$APP_DIR" "$SCRIPT_FILE"
rm -f "$SCRIPT_FILE"
echo "created: $APP_DIR"

import { API_PATHS, HOOK_EVENTS, type HookEvent } from '@soma-kanban/shared'

/**
 * hook は Claude Code の作業を止めてはいけないので、curl が失敗・不在でも、環境変数が空でも、必ず終了コード 0 にする。
 * タイムアウトを 1 秒にしているのも同じ理由（サーバが固まっていても待たせない）。
 *
 * - 認証ヘッダは curl の設定として標準入力（`-K -`）から渡す。`-H` で渡すと実行中の約 1 秒間 `ps` に見えてしまう。
 *   トークンは `tr` で英数字と記号のごく一部だけに絞ってから設定行に埋め込む（`"` や改行で設定行を増やされないため）。
 * - 応答は `-o /dev/null` で捨てる。Claude Code は Stop hook の標準出力の JSON を解釈するので、
 *   別のサーバにポートを奪われたときに指示を注入されてしまう。
 * - 変数はすべて `"$VAR"` の形でしか展開しないので、中身がシェルとして解釈されることはない。
 */
function buildHookCommand(event: HookEvent): string {
  const authConfig = [
    `{ printf 'header = "Authorization: Bearer ';`,
    `printf '%s' "$SOMA_KANBAN_TOKEN" | tr -cd 'A-Za-z0-9._~+/=-';`,
    `printf '"\\n'; }`,
  ].join(' ')
  return [
    '[ -z "$SOMA_KANBAN_SESSION_ID" ] ||',
    `${authConfig} | curl -sS -m 1 -o /dev/null -K - -X POST`,
    '-H "Content-Type: application/json"',
    '-d "{\\"sessionId\\":\\"$SOMA_KANBAN_SESSION_ID\\"}"',
    `"$SOMA_KANBAN_URL${API_PATHS.hook(event)}"`,
    '|| true',
  ].join(' ')
}

const EVENT_NAMES: Record<HookEvent, string> = { stop: 'Stop', notification: 'Notification' }

export function buildClaudeHooksSettings(): string {
  const hooks = Object.fromEntries(
    HOOK_EVENTS.map((event) => [EVENT_NAMES[event], [{ hooks: [{ type: 'command', command: buildHookCommand(event) }] }]]),
  )
  return JSON.stringify({ hooks })
}

import { API_PATHS, HOOK_EVENTS, type HookEvent } from '@soma-kanban/shared'

/**
 * hook は Claude Code の作業を止めてはいけないので、curl が失敗・不在でも、環境変数が空でも、必ず終了コード 0 にする。
 * タイムアウトを 1 秒にしているのも同じ理由（サーバが固まっていても待たせない）。
 * 埋め込む値はすべてシェル変数の参照で、サーバ側が生成した UUID/トークンしか入らない。
 */
function buildHookCommand(event: HookEvent): string {
  return [
    '[ -z "$SOMA_KANBAN_SESSION_ID" ] ||',
    'curl -sS -m 1 -X POST',
    '-H "Authorization: Bearer $SOMA_KANBAN_TOKEN"',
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

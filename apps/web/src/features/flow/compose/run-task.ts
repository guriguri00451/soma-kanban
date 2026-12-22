import type { AgentPreset, Session } from '@soma-kanban/shared'

export const MESSAGE_RUN_NO_PRESET = 'エージェントのプリセットがありません。設定から追加してください。'
export const MESSAGE_RUN_FAILED = 'セッションを起動できませんでした。もう一度試してください。'

export interface RunTaskDeps {
  sessions: {
    forTask(taskId: string): Session[]
    start(taskId: string, presetId: string): Promise<Session | undefined>
  }
  listPresets: () => Promise<AgentPreset[]>
  /** board の TerminalPanel と同じ保存値（localStorage）。無ければ undefined */
  loadDefaultPresetId: () => string | undefined
}

export type RunTaskResult = { ok: true } | { ok: false; message: string }

const isLive = (session: Session): boolean => session.status !== 'exited' && session.status !== 'orphaned'

// board と同じ規則: 保存された既定プリセット → 無い／消えていれば一覧の先頭
export function pickDefaultPreset(presets: AgentPreset[], defaultPresetId: string | undefined): AgentPreset | undefined {
  return presets.find((preset) => preset.id === defaultPresetId) ?? presets[0]
}

// 生きたセッションがあれば起動せず成功扱いにする（二重起動を防ぐ）。
// 失敗の詳細（パスや生出力を含みうる）は呼び出し側へ出さず、固定文言だけ返す
export async function runTask(taskId: string, deps: RunTaskDeps): Promise<RunTaskResult> {
  if (deps.sessions.forTask(taskId).some(isLive)) return { ok: true }
  let presets: AgentPreset[]
  try {
    presets = await deps.listPresets()
  } catch {
    return { ok: false, message: MESSAGE_RUN_FAILED }
  }
  const preset = pickDefaultPreset(presets, deps.loadDefaultPresetId())
  if (!preset) return { ok: false, message: MESSAGE_RUN_NO_PRESET }
  const started = await deps.sessions.start(taskId, preset.id)
  return started ? { ok: true } : { ok: false, message: MESSAGE_RUN_FAILED }
}

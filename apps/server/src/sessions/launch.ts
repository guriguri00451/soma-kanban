import type { Session } from '@soma-kanban/shared'
import type { SessionManager } from './manager.js'

// 起動直後に送った入力は、エージェントが入力欄を描画する前だと捨てられる。
// AgentPreset には readyPattern が無いので、最初の出力のあとに出力が静かになるまでを「準備できた」とみなす。
// 最初の出力を必須にするのは、起動に数秒かかるエージェントが無音のうちに準備完了と誤判定されるのを防ぐため
export const READY_QUIET_MS = 1500
// 準備が整わないまま居座るセッションを残さないための全体の上限
export const READY_TIMEOUT_MS = 30_000

export type SessionLaunchFailure = 'start_failed' | 'exited' | 'timeout'

export class SessionLaunchError extends Error {
  override name = 'SessionLaunchError'
  constructor(readonly failure: SessionLaunchFailure) {
    super(failure)
  }
}

export interface LaunchTiming {
  quietMs?: number
  timeoutMs?: number
}

type LaunchSessions = Pick<SessionManager, 'start' | 'stop' | 'subscribe'>

/**
 * セッションを起動し、入力を受け付けられそうになるまで待つ。
 * 失敗（起動エラー・待機中の終了・タイムアウト）では起動したセッションを止めてから SessionLaunchError を投げる。
 * エラーの文言に cwd などの絶対パスが入らないよう、原因の詳細は呼び出し側へ渡さない
 */
export async function startSessionAndWaitUntilReady(
  sessions: LaunchSessions,
  input: { taskId: string; presetId: string; model?: string },
  timing: LaunchTiming = {},
): Promise<Session> {
  let session: Session
  try {
    session = sessions.start(input)
  } catch {
    throw new SessionLaunchError('start_failed')
  }
  // コマンドが見つからない等は例外ではなく exited(127) で返ってくる
  if (session.status !== 'running' && session.status !== 'waiting') throw new SessionLaunchError('start_failed')

  try {
    await waitUntilReady(sessions, session.id, timing.quietMs ?? READY_QUIET_MS, timing.timeoutMs ?? READY_TIMEOUT_MS)
    return session
  } catch (error) {
    // 既に終了していれば SessionNotRunningError になるが、止めたい状態には達しているので無視する
    await sessions.stop(session.id).catch(() => undefined)
    throw error
  }
}

function waitUntilReady(sessions: LaunchSessions, sessionId: string, quietMs: number, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let quietTimer: NodeJS.Timeout | undefined
    let unsubscribe = () => {}
    const deadline = setTimeout(() => settle(new SessionLaunchError('timeout')), timeoutMs)

    function settle(error?: SessionLaunchError): void {
      clearTimeout(deadline)
      clearTimeout(quietTimer)
      unsubscribe()
      if (error) reject(error)
      else resolve()
    }
    function noteOutput(): void {
      clearTimeout(quietTimer)
      quietTimer = setTimeout(() => settle(), quietMs)
    }

    const subscription = sessions.subscribe(sessionId, (event) => {
      if (event.type === 'data') noteOutput()
      else if (event.session.status !== 'running' && event.session.status !== 'waiting') settle(new SessionLaunchError('exited'))
    })
    unsubscribe = subscription.unsubscribe
    if (subscription.replay !== '') noteOutput()
  })
}

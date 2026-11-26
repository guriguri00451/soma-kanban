import { SessionNotRunningError } from '../../sessions/index.js'
import type { AppServices } from '../../services.js'

const LIVE_STATUSES = ['starting', 'running', 'waiting']

/** タスクに紐づく実行中のセッションと Play を止める。タスク・プロジェクトの削除前に呼ぶ */
export async function stopTaskActivity(services: AppServices, taskId: string): Promise<void> {
  const liveSessions = services.store.sessions
    .list({ taskId })
    .filter((session) => LIVE_STATUSES.includes(session.status))
  await Promise.all(
    liveSessions.map((session) =>
      services.sessions.stop(session.id).catch((error: unknown) => {
        // 止める直前に自然終了した場合は、目的が達成されているので無視する
        if (!(error instanceof SessionNotRunningError)) throw error
      }),
    ),
  )
  if (services.play.get(taskId).status !== 'stopped') await services.play.stop(taskId)
}

export function hasLiveSession(services: AppServices, filter: { presetId: string }): boolean {
  return services.store.sessions
    .list()
    .some((session) => session.presetId === filter.presetId && LIVE_STATUSES.includes(session.status))
}

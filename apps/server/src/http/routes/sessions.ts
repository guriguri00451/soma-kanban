import type { Hono } from 'hono'
import {
  API_PATHS,
  type DeliverSessionAttachmentsResponse,
  type GetSessionLogsResponse,
  type ListSessionsResponse,
  type StartSessionResponse,
  type StopSessionResponse,
} from '@soma-kanban/shared'
import { SessionNotRunningError, SessionStartError } from '../../sessions/index.js'
import type { AppServices } from '../../services.js'
import type { AppEnv } from '../app.js'
import {
  ApiRequestError, badRequest, created, found, idField, optionalQueryId, pathId, readJsonBody,
} from './validate.js'

const MAX_LOGS_PER_RESPONSE = 1000

function parseAfterSeq(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined
  const value = /^\d{1,15}$/.test(raw) ? Number(raw) : Number.NaN
  if (!Number.isSafeInteger(value)) throw badRequest('afterSeq は 0 以上の整数にしてください')
  return value
}

export function registerSessionRoutes(app: Hono<AppEnv>, services: AppServices): void {
  const { store, sessions, attachmentPrompts, status } = services

  app.get(API_PATHS.sessions, (c) => {
    const taskId = optionalQueryId(c, 'taskId')
    return c.json<ListSessionsResponse>({ sessions: store.sessions.list(taskId === undefined ? {} : { taskId }) })
  })

  app.get(API_PATHS.taskSessions(':id'), (c) => {
    const task = found(store.tasks.get(pathId(c, 'タスク')), 'タスク')
    return c.json<ListSessionsResponse>({ sessions: store.sessions.list({ taskId: task.id }) })
  })

  app.post(API_PATHS.sessions, async (c) => {
    const body = await readJsonBody(c)
    const taskId = idField(body, 'taskId')
    const presetId = idField(body, 'presetId')
    found(store.tasks.get(taskId), 'タスク')
    found(store.presets.get(presetId), 'プリセット')
    try {
      const session = sessions.start({ taskId, presetId })
      return created(c, { session } satisfies StartSessionResponse)
    } catch (error) {
      // 作業ディレクトリ不在などの起動前の失敗。メッセージは SessionManager が組み立てたもの
      if (error instanceof SessionStartError) throw badRequest(error.message)
      throw error
    }
  })

  app.post(API_PATHS.sessionStop(':id'), async (c) => {
    const id = pathId(c, 'セッション')
    found(store.sessions.get(id), 'セッション')
    try {
      const session = await sessions.stop(id)
      return c.json<StopSessionResponse>({ session })
    } catch (error) {
      if (error instanceof SessionNotRunningError) {
        throw new ApiRequestError(409, 'session_not_running', 'セッションは実行中ではありません')
      }
      throw error
    }
  })

  // 実行中のセッションへ、タスクの添付画像のパスを送る。渡せない場合も 200 で理由を返す
  app.post(API_PATHS.sessionAttachments(':id'), async (c) => {
    const id = pathId(c, 'セッション')
    const session = found(store.sessions.get(id), 'セッション')
    if (session.status !== 'running' && session.status !== 'waiting') {
      throw new ApiRequestError(409, 'session_not_running', 'セッションは実行中ではありません')
    }
    const result = await attachmentPrompts.build({ taskId: session.taskId, presetId: session.presetId })
    if (result.status === 'skipped') return c.json<DeliverSessionAttachmentsResponse>({ delivery: result })
    try {
      sessions.write(id, `${result.prompt}\r`)
    } catch (error) {
      if (error instanceof SessionNotRunningError) {
        throw new ApiRequestError(409, 'session_not_running', 'セッションは実行中ではありません')
      }
      throw error
    }
    status.noteUserInput(id)
    return c.json<DeliverSessionAttachmentsResponse>({ delivery: { status: 'delivered', count: result.count } })
  })

  app.get(API_PATHS.sessionLogs(':id'), (c) => {
    const id = pathId(c, 'セッション')
    const afterSeq = parseAfterSeq(c.req.query('afterSeq'))
    found(store.sessions.get(id), 'セッション')
    const logs = store.logs.list(id, afterSeq === undefined ? {} : { afterSeq })
    // 古い方から落とす（画面に必要なのは直近の出力）
    return c.json<GetSessionLogsResponse>({ logs: logs.slice(-MAX_LOGS_PER_RESPONSE) })
  })
}

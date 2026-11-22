import type { Hono } from 'hono'
import { HOOK_EVENTS, type HookEvent } from '@soma-kanban/shared'
import type { AppServices } from '../../services.js'
import { isHookRequestForSession, type AppEnv } from '../app.js'
import { ApiRequestError, found, idField, noContent, notFound, readJsonBody } from './validate.js'

const isHookEvent = (value: string): value is HookEvent => HOOK_EVENTS.some((event) => event === value)

export function registerHookRoutes(app: Hono<AppEnv>, services: AppServices): void {
  app.post('/api/hooks/:event', async (c) => {
    const event = c.req.param('event')
    if (!isHookEvent(event)) throw notFound('hook イベント')
    const body = await readJsonBody(c)
    const sessionId = idField(body, 'sessionId')
    // 他セッションの hook トークンで通知を偽装されないよう、存在確認より先に照合する
    if (!isHookRequestForSession(c, sessionId)) {
      throw new ApiRequestError(403, 'forbidden', 'このトークンでは別のセッションの通知は送れません')
    }
    found(services.store.sessions.get(sessionId), 'セッション')
    services.status.handleHook(event, sessionId)
    return noContent(c)
  })
}

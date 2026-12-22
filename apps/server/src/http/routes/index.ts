import { Hono } from 'hono'
import type { AppServices } from '../../services.js'
import type { AppEnv } from '../app.js'
import { registerAiRoutes } from './ai.js'
import { registerAttachmentRoutes } from './attachments.js'
import { registerFinishRoutes } from './finish.js'
import { registerGithubRoutes } from './github.js'
import { registerHookRoutes } from './hooks.js'
import { registerMediaRoutes } from './media.js'
import { registerOrchestrationRoutes } from './orchestration.js'
import { registerPlayRoutes } from './play.js'
import { registerPresetRoutes } from './presets.js'
import { registerProjectRoutes } from './projects.js'
import { registerSessionRoutes } from './sessions.js'
import { registerTaskRoutes } from './tasks.js'
import { handleRouteError } from './validate.js'

/**
 * 認証・Host/Origin・本文上限は createApp のミドルウェアが `/api/*` 全体にかけているので、ここでは重ねない。
 * エラー変換は専用の onError を持つサブアプリにまとめる（T-004 の onError には手を入れない）。
 */
export function registerRoutes(app: Hono<AppEnv>, services: AppServices): void {
  const routes = new Hono<AppEnv>()
  routes.onError(handleRouteError)
  registerProjectRoutes(routes, services)
  registerTaskRoutes(routes, services)
  registerSessionRoutes(routes, services)
  registerPresetRoutes(routes, services)
  registerPlayRoutes(routes, services)
  registerAiRoutes(routes, services)
  registerHookRoutes(routes, services)
  registerMediaRoutes(routes, services)
  registerAttachmentRoutes(routes, services)
  registerOrchestrationRoutes(routes, services)
  registerFinishRoutes(routes, services)
  registerGithubRoutes(routes, services)
  app.route('/', routes)
}

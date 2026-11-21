import { Hono } from 'hono'
import type { Context } from 'hono'
import {
  API_PATHS,
  type ApiErrorBody,
  type ApiErrorCode,
  type AuthExchangeResponse,
  type WsTicketResponse,
} from '@soma-kanban/shared'
import { createAuthContext, type AuthContext } from './security/auth.js'
import {
  extractBearerToken,
  isAllowedHost,
  isAllowedOrigin,
  isApiLikePath,
} from './security/guard.js'
import { SECURITY_HEADERS } from './security/headers.js'
import { loadStaticFile } from './security/static.js'

export interface AppOptions {
  /** マスタートークン（Bearer 専用。ブラウザには渡さない） */
  token: string
  port: number
  webDistDir?: string
  /** T-010 が app と verifyUpgrade / consumeTicket を同じ認証コンテキストから取るために渡す */
  auth?: AuthContext
}

// 認証なしで通してよい API はここだけ（既定は拒否）。追加するときは必ずレビューを通すこと。
// 注意: API は `/api` の下にだけ作る。`/api` 以外のルートは認証の外になる（GET/HEAD は静的配信扱い）
const PUBLIC_API_PATHS: ReadonlySet<string> = new Set([API_PATHS.authExchange])

function errorResponse(c: Context, status: 400 | 401 | 403 | 404 | 500, code: ApiErrorCode, message: string) {
  const body: ApiErrorBody = { error: { code, message } }
  return c.json(body, status)
}

function applySecurityHeaders(c: Context): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.header(name, value)
  if (isApiLikePath(new URL(c.req.url).pathname)) c.header('Cache-Control', 'no-store')
}

export function createApp(options: AppOptions): Hono {
  const { port, webDistDir } = options
  const auth = options.auth ?? createAuthContext({ token: options.token, port })
  const app = new Hono()

  app.use('*', async (c, next) => {
    await next()
    applySecurityHeaders(c)
  })

  // 認証より先に Host / Origin を検証する（DNS rebinding・CSRF 対策）
  app.use('*', async (c, next) => {
    if (!isAllowedHost(c.req.header('host'), port)) {
      return errorResponse(c, 403, 'forbidden', 'Host header is not allowed')
    }
    const origin = c.req.header('origin')
    if (origin !== undefined && !isAllowedOrigin(origin, port)) {
      return errorResponse(c, 403, 'forbidden', 'Origin is not allowed')
    }
    await next()
  })

  // WS の結線（T-010）が済むまでは、Upgrade を静的配信などに落とさず明示的に拒否する
  app.use('*', async (c, next) => {
    if (c.req.header('upgrade') !== undefined) {
      return errorResponse(c, 400, 'bad_request', 'WebSocket upgrade is not supported here')
    }
    await next()
  })

  // 既定拒否: 公開と明示したもの以外で API らしいパス・状態変更メソッドは Bearer を要求する。
  // Cookie ヘッダ・クエリのトークンは意図的に見ない（Cookie はポートで分離されず他のローカルサーバへ漏れるため）
  app.use('*', async (c, next) => {
    const method = c.req.method
    const pathname = new URL(c.req.url).pathname
    const isReadMethod = method === 'GET' || method === 'HEAD'
    const isPublicApi = method === 'POST' && PUBLIC_API_PATHS.has(pathname)
    const isPublicStatic = isReadMethod && !isApiLikePath(pathname)
    if (!isPublicApi && !isPublicStatic) {
      if (!auth.isAuthorizedToken(extractBearerToken(c.req.header('authorization')))) {
        return errorResponse(c, 401, 'unauthorized', 'Authentication required')
      }
    }
    await next()
  })

  app.post(API_PATHS.authExchange, async (c) => {
    const body: unknown = await c.req.json().catch(() => null)
    const code = typeof body === 'object' && body !== null ? (body as { code?: unknown }).code : undefined
    if (typeof code !== 'string') {
      return errorResponse(c, 400, 'bad_request', 'code must be a string')
    }
    const token = auth.exchangeLaunchCode(code)
    if (token === null) {
      return errorResponse(c, 401, 'unauthorized', 'Launch code is invalid, used or expired')
    }
    const response: AuthExchangeResponse = { token }
    return c.json(response)
  })

  app.post(API_PATHS.authWsTicket, (c) => {
    const response: WsTicketResponse = { ticket: auth.issueWsTicket() }
    return c.json(response)
  })

  app.get('/api/health', (c) => c.json({ ok: true }))

  app.onError((error, c) => {
    // メッセージにトークンや内部情報が混ざらないよう、詳細はクライアントに返さない
    console.error('unhandled error:', error.name)
    const response = errorResponse(c, 500, 'internal_error', 'Internal server error')
    applySecurityHeaders(c)
    return response
  })

  // 静的配信は notFound に置く。後続タスクが足す API ルートより前に catch-all が割り込まないため
  app.notFound(async (c) => {
    const isReadMethod = c.req.method === 'GET' || c.req.method === 'HEAD'
    const pathname = new URL(c.req.url).pathname
    if (!webDistDir || !isReadMethod || isApiLikePath(pathname)) {
      return errorResponse(c, 404, 'not_found', 'Not found')
    }
    const file = await loadStaticFile(webDistDir, pathname)
    if (!file) return errorResponse(c, 404, 'not_found', 'Not found')
    return new Response(c.req.method === 'HEAD' ? null : new Uint8Array(file.body), {
      status: 200,
      headers: { 'Content-Type': file.contentType },
    })
  })

  return app
}

import { Hono } from 'hono'
import type { Context } from 'hono'
import type { ApiErrorBody, ApiErrorCode } from '@soma-kanban/shared'
import {
  TOKEN_COOKIE_NAME,
  extractBearerToken,
  extractCookieToken,
  isAllowedHost,
  isAllowedOrigin,
  isValidToken,
} from './security/guard.js'
import { SECURITY_HEADERS, loadStaticFile } from './security/static.js'

export interface AppOptions {
  token: string
  port: number
  webDistDir?: string
}

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function errorResponse(c: Context, status: 401 | 403 | 404 | 500, code: ApiErrorCode, message: string) {
  const body: ApiErrorBody = { error: { code, message } }
  return c.json(body, status)
}

function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/')
}

export function createApp(options: AppOptions): Hono {
  const { token, port, webDistDir } = options
  const app = new Hono()

  app.use('*', async (c, next) => {
    await next()
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.header(name, value)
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

  // トークンをクエリで受けるのはここだけ。Cookie に移して URL からは消す
  app.use('/', async (c, next) => {
    const queryToken = c.req.query('token')
    if (c.req.method === 'GET' && queryToken !== undefined && isValidToken(queryToken, token)) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: '/',
          'Set-Cookie': `${TOKEN_COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/`,
        },
      })
    }
    await next()
  })

  app.use('/api/*', async (c, next) => {
    const bearer = extractBearerToken(c.req.header('authorization'))
    const hasValidBearer = isValidToken(bearer, token)
    const hasValidCookie = isValidToken(extractCookieToken(c.req.header('cookie')), token)
    if (!hasValidBearer && !hasValidCookie) {
      return errorResponse(c, 401, 'unauthorized', 'Authentication required')
    }
    // Origin の無い状態変更は Cookie では許さない（Cookie は他サイトからも自動で付くため）
    if (
      STATE_CHANGING_METHODS.has(c.req.method) &&
      c.req.header('origin') === undefined &&
      !hasValidBearer
    ) {
      return errorResponse(c, 403, 'forbidden', 'Origin header is required for cookie authentication')
    }
    await next()
  })

  app.get('/api/health', (c) => c.json({ ok: true }))

  app.onError((error, c) => {
    // メッセージにトークンや内部情報が混ざらないよう、詳細はクライアントに返さない
    console.error('unhandled error:', error.name)
    return errorResponse(c, 500, 'internal_error', 'Internal server error')
  })

  // 静的配信は notFound に置く。後続タスクが足す API ルートより前に catch-all が割り込まないため
  app.notFound(async (c) => {
    const isReadMethod = c.req.method === 'GET' || c.req.method === 'HEAD'
    const pathname = new URL(c.req.url).pathname
    if (!webDistDir || !isReadMethod || isApiPath(pathname)) {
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

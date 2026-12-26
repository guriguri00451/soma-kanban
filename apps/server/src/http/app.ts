import { Hono } from 'hono'
import type { Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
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
import type { AppServices } from '../services.js'
import { DEV_PROBE_HEADER, type DevProxyProbe } from '../dev-proxy-probe.js'
import { registerRoutes } from './routes/index.js'

export interface AppEnv {
  Variables: {
    /** hook トークンで通ったときだけ入る。フル権限の認証では undefined */
    hookSessionId?: string
  }
}

export const EXCHANGE_BODY_LIMIT_BYTES = 1024
export const API_BODY_LIMIT_BYTES = 25 * 1024 * 1024

/**
 * 画像の本体を受けるルート。サイズ上限を設けない（人間の決定）ので共通の本文制限から外す。
 * 本文を読むのは認証の後のハンドラだけなので、未認証のリクエストに巨大な本文を読ませることにはならない。
 * ハンドラはストリームのままディスクへ書き、メモリに溜めないこと
 */
const UNLIMITED_BODY_ROUTES: ReadonlyArray<{ method: string; pattern: RegExp }> = [
  { method: 'POST', pattern: /^\/api\/tasks\/[^/]+\/attachments$/ },
  { method: 'PUT', pattern: /^\/api\/tasks\/[^/]+\/attachments\/[^/]+\/edited$/ },
  { method: 'POST', pattern: /^\/api\/annotation-images$/ },
]

export function hasUnlimitedBody(method: string, pathname: string): boolean {
  return UNLIMITED_BODY_ROUTES.some((route) => route.method === method && route.pattern.test(pathname))
}

export interface AppOptions {
  /** マスタートークン（Bearer 専用。ブラウザには渡さない） */
  token: string
  port: number
  /** 開発時だけ足す許可オリジン。`auth` を渡す場合はそちらの devOrigins が使われる */
  devOrigins?: readonly string[]
  webDistDir?: string
  /** T-010 が app と verifyUpgrade / consumeTicket を同じ認証コンテキストから取るために渡す */
  auth?: AuthContext
  /** 省略時は API ルートを足さない（認証まわりだけを試すテスト用） */
  services?: AppServices
  /** dev のときだけ。画面オリジンの proxy がこのサーバに届くかを確かめる目印を受け取る */
  devProxyProbe?: DevProxyProbe
}

// 認証なしで通してよい API はここだけ（既定は拒否）。追加するときは必ずレビューを通すこと。
// 注意: API は `/api` の下にだけ作る。`/api` 以外のルートは認証の外になる（GET/HEAD は静的配信扱い）
const PUBLIC_API_PATHS: ReadonlySet<string> = new Set([API_PATHS.authExchange])

function errorResponse(c: Context, status: 400 | 413 | 401 | 403 | 404 | 500, code: ApiErrorCode, message: string) {
  const body: ApiErrorBody = { error: { code, message } }
  return c.json(body, status)
}

// POST /api/hooks/<event> だけが hook トークンの対象。生のパスで厳密に判定し、
// 表記ゆれ（%2f・大文字小文字など）は fail closed（= hook トークンでは通さない）にする
const HOOK_PATH_PATTERN = /^\/api\/hooks\/[A-Za-z0-9_-]+$/

// 親（coordinator）の AI が、自分のセッションの hook トークンで子を操作するための経路。
// マスタートークンをエージェントに渡さずに済むよう、ここに挙げたものだけに限って hook トークンを通す。
// 計画欄（/plan）は親が自分の概要に計画を書くため。概要全体を変えられる PATCH /api/tasks/:id は通さない
// 「その hook トークンのセッションが :parentId 自身のものか」はルート側（authorizeParent）で必ず確かめる
const ID_SEGMENT = '[A-Za-z0-9_-]+'
const ORCHESTRATION_HOOK_ROUTES: ReadonlyArray<{ method: string; pattern: RegExp }> = [
  { method: 'POST', pattern: new RegExp(`^/api/tasks/${ID_SEGMENT}/children$`) },
  { method: 'GET', pattern: new RegExp(`^/api/tasks/${ID_SEGMENT}/children$`) },
  { method: 'POST', pattern: new RegExp(`^/api/tasks/${ID_SEGMENT}/children/${ID_SEGMENT}/feedback$`) },
  { method: 'POST', pattern: new RegExp(`^/api/tasks/${ID_SEGMENT}/orchestration/merge$`) },
  { method: 'GET', pattern: new RegExp(`^/api/tasks/${ID_SEGMENT}/plan$`) },
  { method: 'PUT', pattern: new RegExp(`^/api/tasks/${ID_SEGMENT}/plan$`) },
]

function isHookTokenRoute(method: string, pathname: string): boolean {
  if (method === 'POST' && HOOK_PATH_PATTERN.test(pathname)) return true
  return ORCHESTRATION_HOOK_ROUTES.some((route) => route.method === method && route.pattern.test(pathname))
}

/**
 * hooks のハンドラ用。本文の sessionId が、認証に使われた hook トークンのセッションと一致するか。
 * フル権限（マスター・セッショントークン）で認証されたリクエストは確認なしで true（hooks のテスト用）
 */
export function isHookRequestForSession(c: Context<AppEnv>, bodySessionId: string): boolean {
  const hookSessionId = c.get('hookSessionId')
  return hookSessionId === undefined || hookSessionId === bodySessionId
}

// 信頼できない中身を返すルート（メディア配信）が付ける、既定より厳しい CSP。これだけは上書きしない。
// 値を完全一致にして、`sandbox allow-scripts` のように権限を足した値でルートが CSP を弱められないようにする
const ROUTE_SANDBOX_CSP = 'sandbox'

function applySecurityHeaders(c: Context): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (name === 'Content-Security-Policy' && c.res.headers.get(name) === ROUTE_SANDBOX_CSP) continue
    c.header(name, value)
  }
  if (isApiLikePath(new URL(c.req.url).pathname)) c.header('Cache-Control', 'no-store')
}

export function createApp(options: AppOptions): Hono<AppEnv> {
  const { port, webDistDir } = options
  const auth = options.auth ?? createAuthContext({ token: options.token, port, devOrigins: options.devOrigins })
  const app = new Hono<AppEnv>()

  app.use('*', async (c, next) => {
    await next()
    applySecurityHeaders(c)
  })

  // 目印を覚えるだけで応答は変えない（この後の Host 検証・認証でいつも通り扱われる）
  const { devProxyProbe } = options
  if (devProxyProbe) {
    app.use('*', async (c, next) => {
      devProxyProbe.observe(new URL(c.req.url).pathname, c.req.header(DEV_PROBE_HEADER))
      await next()
    })
  }

  // 認証より先に Host / Origin を検証する（DNS rebinding・CSRF 対策）
  app.use('*', async (c, next) => {
    if (!isAllowedHost(c.req.header('host'), port, auth.devOrigins)) {
      return errorResponse(c, 403, 'forbidden', 'Host header is not allowed')
    }
    const origin = c.req.header('origin')
    if (origin !== undefined && !isAllowedOrigin(origin, port, auth.devOrigins)) {
      return errorResponse(c, 403, 'forbidden', 'Origin is not allowed')
    }
    await next()
  })

  // 認証より前に本文サイズを制限する（未認証のリクエストに巨大な本文を読ませないため）。
  // 公開の exchange は小さく、他は通常の JSON が入る分だけ大きくする。画像アップロードは UNLIMITED_BODY_ROUTES
  const limiters = new Map(
    [EXCHANGE_BODY_LIMIT_BYTES, API_BODY_LIMIT_BYTES].map((maxSize) => [
      maxSize,
      bodyLimit({
        maxSize,
        onError: (c) =>
          errorResponse(c, 413, 'bad_request', `Request body exceeds the limit of ${maxSize} bytes`),
      }),
    ]),
  )
  app.use('*', (c, next) => {
    const pathname = new URL(c.req.url).pathname
    if (hasUnlimitedBody(c.req.method, pathname)) return next()
    return limiters.get(pathname === API_PATHS.authExchange ? EXCHANGE_BODY_LIMIT_BYTES : API_BODY_LIMIT_BYTES)!(c, next)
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
      const bearer = extractBearerToken(c.req.header('authorization'))
      if (!auth.isAuthorizedToken(bearer)) {
        const hook =
          bearer !== undefined && isHookTokenRoute(method, pathname)
            ? auth.hookTokens.verify(bearer)
            : undefined
        if (!hook) return errorResponse(c, 401, 'unauthorized', 'Authentication required')
        c.set('hookSessionId', hook.sessionId)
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

  if (options.services) registerRoutes(app, options.services)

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

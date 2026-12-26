import { mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { API_BODY_LIMIT_BYTES, EXCHANGE_BODY_LIMIT_BYTES, createApp, hasUnlimitedBody, isHookRequestForSession } from '../app.js'
import { LAUNCH_CODE_TTL_MS, WS_TICKET_TTL_MS, createAuthContext } from './auth.js'
import { parseDevOrigins } from './guard.js'
import { verifyUpgrade } from './upgrade.js'
import { HookTokenRegistry } from './hook-tokens.js'

const TOKEN = 'a'.repeat(64)
const PORT = 4317
const HOST = `127.0.0.1:${PORT}`
const ORIGIN = `http://127.0.0.1:${PORT}`

let clock = 1_000_000
const auth = createAuthContext({ token: TOKEN, port: PORT, now: () => clock })
const app = createApp({ token: TOKEN, port: PORT, auth })
app.get('/api/test-new-route', (c) => c.json({ secret: true }))
app.post('/api/hooks/stop', async (c) => {
  const body = (await c.req.json()) as { sessionId: string }
  return c.json({ matches: isHookRequestForSession(c, body.sessionId) })
})
app.post('/api/tasks', (c) => c.json({ created: true }))
app.post('/api/echo', async (c) => c.json({ length: (await c.req.text()).length }))
app.get('/api/boom', () => {
  throw new Error('boom')
})
const request = (url: string, headers: Record<string, string> = {}, method = 'GET', body?: unknown) =>
  app.request(`http://127.0.0.1:${PORT}${url}`, {
    method,
    headers: { Host: HOST, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` })
const exchange = (code: string) => request('/api/auth/exchange', {}, 'POST', { code })
const issueTicket = async () =>
  ((await (await request('/api/auth/ws-ticket', bearer(TOKEN), 'POST')).json()) as { ticket: string }).ticket

describe('bearer authentication', () => {
  it('returns 401 without a token', async () => {
    const res = await request('/api/health')
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ error: { code: 'unauthorized' } })
  })

  it('returns 401 with a wrong Bearer token', async () => {
    expect((await request('/api/health', bearer('wrong'))).status).toBe(401)
  })

  it('returns 401 when the Bearer token has a different length', async () => {
    expect((await request('/api/health', bearer(`${TOKEN}x`))).status).toBe(401)
  })

  it('returns 200 with the master token', async () => {
    expect((await request('/api/health', bearer(TOKEN))).status).toBe(200)
  })

  it('returns 401 when the token is given in the query', async () => {
    expect((await request(`/api/health?token=${TOKEN}`)).status).toBe(401)
  })

  it('does not issue a cookie for GET /?token=', async () => {
    const res = await request(`/?token=${TOKEN}`)
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(res.status).not.toBe(302)
  })
})

describe('cookies are ignored', () => {
  it('returns 401 for the master token sent only as a cookie', async () => {
    expect((await request('/api/health', { Cookie: `soma_kanban_token=${TOKEN}` })).status).toBe(401)
  })

  it('returns 401 for a session token sent only as a cookie', async () => {
    const sessionToken = ((await (await exchange(auth.launchCode)).json()) as { token: string }).token
    const res = await request('/api/health', { Cookie: `soma_kanban_token=${sessionToken}` })
    expect(res.status).toBe(401)
  })

  it('never sets Set-Cookie on any response', async () => {
    const responses = [
      await request('/api/health', bearer(TOKEN)),
      await request('/api/health'),
      await request('/'),
      await request('/api/auth/exchange', {}, 'POST', { code: 'bad' }),
      await request('/api/boom', bearer(TOKEN)),
    ]
    for (const res of responses) expect(res.headers.get('set-cookie')).toBeNull()
  })
})

describe('launch code exchange', () => {
  // 各テストで新しい認証コンテキストを使う（コードは 1 回限りのため）
  function freshApp() {
    const freshAuth = createAuthContext({ token: TOKEN, port: PORT, now: () => clock })
    const freshApp = createApp({ token: TOKEN, port: PORT, auth: freshAuth })
    const post = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
      freshApp.request(`http://127.0.0.1:${PORT}${path}`, {
        method: 'POST',
        headers: { Host: HOST, 'Content-Type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    const get = (path: string, headers: Record<string, string> = {}) =>
      freshApp.request(`http://127.0.0.1:${PORT}${path}`, { headers: { Host: HOST, ...headers } })
    return { freshAuth, post, get }
  }

  it('exchanges the code for a session token that works as Bearer and differs from the master', async () => {
    const { freshAuth, post, get } = freshApp()
    const res = await post('/api/auth/exchange', { code: freshAuth.launchCode })
    const { token } = (await res.json()) as { token: string }

    expect(res.status).toBe(200)
    expect(token).toMatch(/^[0-9a-f]{64}$/)
    expect(token).not.toBe(TOKEN)
    expect((await get('/api/health', bearer(token))).status).toBe(200)
  })

  it('rejects the second exchange of the same code', async () => {
    const { freshAuth, post } = freshApp()
    await post('/api/auth/exchange', { code: freshAuth.launchCode })
    expect((await post('/api/auth/exchange', { code: freshAuth.launchCode })).status).toBe(401)
  })

  it('rejects the code after it expires', async () => {
    const { freshAuth, post } = freshApp()
    clock += LAUNCH_CODE_TTL_MS
    expect((await post('/api/auth/exchange', { code: freshAuth.launchCode })).status).toBe(401)
  })

  it('rejects a wrong code and keeps the right one usable', async () => {
    const { freshAuth, post } = freshApp()
    expect((await post('/api/auth/exchange', { code: 'f'.repeat(32) })).status).toBe(401)
    expect((await post('/api/auth/exchange', { code: freshAuth.launchCode })).status).toBe(200)
  })

  it('returns 400 for a malformed body', async () => {
    const { post } = freshApp()
    expect((await post('/api/auth/exchange', { code: 123 })).status).toBe(400)
    expect((await post('/api/auth/exchange')).status).toBe(400)
  })

  it('still validates Host and Origin on the public exchange endpoint', async () => {
    const { freshAuth, post } = freshApp()
    expect((await post('/api/auth/exchange', { code: freshAuth.launchCode }, { Host: 'evil.com' })).status).toBe(403)
    expect((await post('/api/auth/exchange', { code: freshAuth.launchCode }, { Origin: 'http://evil.com' })).status).toBe(403)
  })

  it('rejects the session tokens of another instance', async () => {
    const { freshAuth, post } = freshApp()
    const { token } = (await (await post('/api/auth/exchange', { code: freshAuth.launchCode })).json()) as { token: string }
    expect((await request('/api/health', bearer(token))).status).toBe(401)
  })
})

describe('websocket tickets', () => {
  const verify = (ticket: string | undefined, headers: Record<string, string | undefined> = {}) =>
    verifyUpgrade(
      {
        headers: { host: HOST, origin: ORIGIN, ...headers },
        url: ticket === undefined ? '/ws' : `/ws?ticket=${ticket}`,
      },
      { port: PORT, consumeTicket: auth.consumeTicket },
    )

  it('requires authentication to issue a ticket', async () => {
    expect((await request('/api/auth/ws-ticket', {}, 'POST')).status).toBe(401)
  })

  it('accepts a fresh ticket once and rejects the second use', async () => {
    const ticket = await issueTicket()
    expect(ticket).toMatch(/^[0-9a-f]{32}$/)
    expect(verify(ticket)).toEqual({ ok: true })
    expect(verify(ticket)).toEqual({ ok: false, status: 401 })
  })

  it('rejects an expired ticket', async () => {
    const ticket = await issueTicket()
    clock += WS_TICKET_TTL_MS
    expect(verify(ticket)).toEqual({ ok: false, status: 401 })
  })

  it('rejects a missing or made-up ticket', () => {
    expect(verify(undefined)).toEqual({ ok: false, status: 401 })
    expect(verify('f'.repeat(32))).toEqual({ ok: false, status: 401 })
  })

  it('returns 403 without Origin, with a bad Origin or with a bad Host', async () => {
    const ticket = await issueTicket()
    expect(verify(ticket, { origin: undefined })).toEqual({ ok: false, status: 403 })
    expect(verify(ticket, { origin: 'http://evil.com' })).toEqual({ ok: false, status: 403 })
    expect(verify(ticket, { host: 'evil.com' })).toEqual({ ok: false, status: 403 })
  })

  it('does not accept a cookie or the master token instead of a ticket', () => {
    expect(verify(undefined, { cookie: `soma_kanban_token=${TOKEN}`, authorization: `Bearer ${TOKEN}` })).toEqual({
      ok: false,
      status: 401,
    })
  })
})

describe('default deny and bypass attempts', () => {
  it.each(['/API/health', '//api/health', '/api/health/', '/api%2Fhealth', '/%61pi/health', '/api%252Fhealth', '/api\\health'])(
    'does not serve %s without authentication',
    async (url) => {
      const res = await request(url)
      expect([401, 404]).toContain(res.status)
    },
  )

  it('does not serve index.html for API-like paths even when authenticated', async () => {
    const res = await request('/API/health', bearer(TOKEN))
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ error: { code: 'not_found' } })
  })

  it('requires auth for a newly added /api route that is not in the allowlist', async () => {
    expect((await request('/api/test-new-route')).status).toBe(401)
    expect((await request('/api/test-new-route', bearer(TOKEN))).status).toBe(200)
  })

  it('requires auth for unauthenticated state-changing requests outside /api', async () => {
    expect((await request('/anything', {}, 'POST')).status).toBe(401)
  })

  it('returns 400 for requests carrying an Upgrade header', async () => {
    const res = await request('/', { Upgrade: 'websocket', Connection: 'Upgrade' })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: { code: 'bad_request' } })
  })

  it('returns 403 for a bad Origin even with a valid Bearer', async () => {
    expect((await request('/api/health', { ...bearer(TOKEN), Origin: 'http://evil.com' })).status).toBe(403)
    expect((await request('/api/health', { ...bearer(TOKEN), Origin: 'null' })).status).toBe(403)
  })

  it('returns no CORS headers', async () => {
    const res = await request('/api/health', { ...bearer(TOKEN), Origin: ORIGIN })
    expect([...res.headers.keys()].some((name) => name.startsWith('access-control-'))).toBe(false)
  })
})

describe('Host validation', () => {
  it.each(['evil.com', '127.0.0.1:9999', 'localhost.evil.com', 'localhost.evil.com:4317'])(
    'returns 403 for Host %s even with valid auth',
    async (host) => {
      const res = await request('/api/health', { Host: host, ...bearer(TOKEN) })
      expect(res.status).toBe(403)
      expect(await res.json()).toMatchObject({ error: { code: 'forbidden' } })
    },
  )

  it('accepts localhost:<port>', async () => {
    expect((await request('/api/health', { Host: `localhost:${PORT}`, ...bearer(TOKEN) })).status).toBe(200)
  })
})

describe('route-set Content-Security-Policy', () => {
  const cspApp = createApp({ token: TOKEN, port: PORT, auth })
  cspApp.get('/api/csp-sandbox', (c) => c.body('x', 200, { 'Content-Security-Policy': 'sandbox' }))
  cspApp.get('/api/csp-weak', (c) => c.body('x', 200, { 'Content-Security-Policy': "default-src *" }))
  cspApp.get('/api/csp-sandbox-extended', (c) =>
    c.body('x', 200, { 'Content-Security-Policy': 'sandbox allow-scripts allow-same-origin' }))
  const get = (url: string) => cspApp.request(`${ORIGIN}${url}`, { headers: { Host: HOST, ...bearer(TOKEN) } })

  it('keeps a route-set "sandbox" policy', async () => {
    expect((await get('/api/csp-sandbox')).headers.get('content-security-policy')).toBe('sandbox')
  })

  it('overwrites any other route-set policy, including a sandbox with extra permissions', async () => {
    for (const url of ['/api/csp-weak', '/api/csp-sandbox-extended']) {
      expect((await get(url)).headers.get('content-security-policy')).toContain("default-src 'self'")
    }
  })
})

describe('response headers', () => {
  it('adds the hardening headers to a normal response', async () => {
    const res = await request('/api/health', bearer(TOKEN))
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
    const csp = res.headers.get('content-security-policy') ?? ''
    for (const directive of [
      "default-src 'self'",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      'frame-src http://127.0.0.1:* http://localhost:*',
      "script-src 'self'",
    ]) {
      expect(csp).toContain(directive)
    }
  })

  it('sets Cache-Control: no-store on /api responses, including errors', async () => {
    expect((await request('/api/health', bearer(TOKEN))).headers.get('cache-control')).toBe('no-store')
    expect((await request('/api/health')).headers.get('cache-control')).toBe('no-store')
  })

  it('adds the headers to 401, 403 and 404 responses', async () => {
    const responses = [
      await request('/api/health'),
      await request('/api/health', { Host: 'evil.com' }),
      await request('/api/nope', bearer(TOKEN)),
    ]
    for (const res of responses) {
      expect(res.headers.get('x-frame-options')).toBe('DENY')
      expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    }
  })

  it('adds the headers to onError responses', async () => {
    const res = await request('/api/boom', bearer(TOKEN))
    expect(res.status).toBe(500)
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toMatchObject({ error: { code: 'internal_error' } })
  })
})

describe('static serving', () => {
  let staticApp: ReturnType<typeof createApp>
  const get = (url: string) =>
    staticApp.request(`http://127.0.0.1:${PORT}${url}`, { headers: { Host: HOST } })

  beforeAll(async () => {
    const base = await mkdtemp(path.join(tmpdir(), 'soma-kanban-static-'))
    const dist = path.join(base, 'dist')
    await mkdir(path.join(dist, 'assets'), { recursive: true })
    await writeFile(path.join(dist, 'index.html'), '<html>index</html>')
    await writeFile(path.join(dist, 'assets', 'app.js'), 'console.log(1)')
    await writeFile(path.join(dist, 'manifest.webmanifest'), '{"name":"x"}')
    await writeFile(path.join(base, 'package.json'), '{"secret":true}')
    await writeFile(path.join(base, 'secret.txt'), 'secret')
    await symlink(path.join(base, 'secret.txt'), path.join(dist, 'link.txt'))
    await symlink(base, path.join(dist, 'linkdir'))
    staticApp = createApp({ token: TOKEN, port: PORT, webDistDir: dist })
  })

  it('serves index.html at /', async () => {
    const res = await get('/')
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('index')
  })

  it('falls back to index.html for unknown SPA paths', async () => {
    const res = await get('/board/some-task')
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('index')
  })

  it('serves existing files with their content type', async () => {
    const res = await get('/assets/app.js')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('javascript')
  })

  it('serves the web app manifest without auth as application/manifest+json', async () => {
    const res = await get('/manifest.webmanifest')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('application/manifest+json')
  })

  it('returns a JSON 404 for unknown /api paths', async () => {
    const res = await staticApp.request(`http://127.0.0.1:${PORT}/api/unknown`, {
      headers: { Host: HOST, ...bearer(TOKEN) },
    })
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ error: { code: 'not_found' } })
  })

  it.each([
    '/../package.json',
    '/%2e%2e/package.json',
    '/..%2fpackage.json',
    '/..%2Fpackage.json',
    '/assets/..%2f..%2fpackage.json',
    '/%00',
    '/assets/app.js%00.png',
    '/link.txt',
    '/linkdir/package.json',
    '/linkdir/secret.txt',
    '/assets/%5c..%5cpackage.json',
  ])('returns 404 for %s', async (url) => {
    expect((await get(url)).status).toBe(404)
  })

  it('returns 404 for a malformed percent escape', async () => {
    expect((await get('/%E0%A4%A')).status).toBe(404)
  })

  it('serves nothing statically when webDistDir is omitted', async () => {
    expect((await request('/')).status).toBe(404)
  })

  it('adds security headers to static responses', async () => {
    const res = await get('/')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    const csp = res.headers.get('content-security-policy') ?? ''
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain('frame-src http://127.0.0.1:*')
    expect(csp).toContain("connect-src 'self'")
  })

  it('adds security headers to API responses too', async () => {
    const res = await request('/api/health')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  })
})

describe('body limits', () => {
  const chunkedBody = (totalBytes: number, chunkBytes = 64 * 1024) => {
    let sent = 0
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= totalBytes) return controller.close()
        const size = Math.min(chunkBytes, totalBytes - sent)
        sent += size
        controller.enqueue(new Uint8Array(size))
      },
    })
  }
  const postChunked = (path: string, totalBytes: number, headers: Record<string, string> = {}) =>
    app.request(`http://127.0.0.1:${PORT}${path}`, {
      method: 'POST',
      headers: { Host: HOST, 'Transfer-Encoding': 'chunked', ...headers },
      body: chunkedBody(totalBytes),
      // Node の fetch はストリーム本文に duplex 指定が必要
      duplex: 'half',
    })

  it('returns 413 for an exchange body over 1KB', async () => {
    const res = await request('/api/auth/exchange', {}, 'POST', { code: 'x'.repeat(EXCHANGE_BODY_LIMIT_BYTES + 1) })
    expect(res.status).toBe(413)
    expect(await res.json()).toMatchObject({ error: { code: 'bad_request', message: expect.stringContaining('1024') } })
  })

  it('returns 413 for an API body over 25MB, before authentication', async () => {
    const res = await request('/api/echo', { 'Content-Type': 'text/plain' }, 'POST', 'x'.repeat(API_BODY_LIMIT_BYTES))
    // JSON.stringify が引用符 2 文字を足すので上限を超える
    expect(res.status).toBe(413)
    expect(res.headers.get('x-frame-options')).toBe('DENY')
  })

  it('accepts an authenticated API body under the limit', async () => {
    const res = await request('/api/echo', bearer(TOKEN), 'POST', 'x'.repeat(1024 * 1024))
    expect(res.status).toBe(200)
  })

  it('aborts chunked uploads without Content-Length once the limit is exceeded', async () => {
    const res = await postChunked('/api/auth/exchange', EXCHANGE_BODY_LIMIT_BYTES * 4)
    expect(res.status).toBe(413)
  })

  it('aborts chunked uploads over 25MB on other API paths even when unauthenticated', async () => {
    const res = await postChunked('/api/echo', API_BODY_LIMIT_BYTES + 1)
    expect(res.status).toBe(413)
  })
})

describe('hasUnlimitedBody', () => {
  it.each([
    ['POST', '/api/tasks/t1/attachments'],
    ['PUT', '/api/tasks/t1/attachments/a1/edited'],
    ['POST', '/api/annotation-images'],
  ])('exempts %s %s from the shared body limit', (method, pathname) => {
    expect(hasUnlimitedBody(method, pathname)).toBe(true)
  })

  it.each([
    ['POST', '/api/tasks'],
    ['POST', '/api/annotations'],
    ['POST', '/api/auth/exchange'],
    ['GET', '/api/tasks/t1/attachments'],
    ['PUT', '/api/tasks/t1/attachments'],
    ['POST', '/api/tasks/t1/attachments/extra'],
    ['POST', '/api/tasks/t1/x/attachments'],
  ])('keeps the shared limit on %s %s', (method, pathname) => {
    expect(hasUnlimitedBody(method, pathname)).toBe(false)
  })
})

describe('HookTokenRegistry', () => {
  it('verifies an issued token and rejects unknown ones', () => {
    const registry = new HookTokenRegistry()
    const token = registry.issue('s1')
    expect(token).toMatch(/^[0-9a-f]{64}$/)
    expect(registry.verify(token)).toEqual({ sessionId: 's1' })
    expect(registry.verify('f'.repeat(64))).toBeUndefined()
  })

  it('invalidates the old token when the same session is issued again', () => {
    const registry = new HookTokenRegistry()
    const oldToken = registry.issue('s1')
    const newToken = registry.issue('s1')
    expect(registry.verify(oldToken)).toBeUndefined()
    expect(registry.verify(newToken)).toEqual({ sessionId: 's1' })
  })

  it('invalidates the token on revoke and ignores unknown sessions', () => {
    const registry = new HookTokenRegistry()
    const token = registry.issue('s1')
    registry.revoke('unknown')
    registry.revoke('s1')
    expect(registry.verify(token)).toBeUndefined()
  })
})

describe('hook tokens in the HTTP layer', () => {
  const hookPost = (path: string, token: string, body: unknown = { sessionId: 's1' }) =>
    request(path, bearer(token), 'POST', body)

  it('lets a hook token call POST /api/hooks/stop and exposes the session match', async () => {
    const token = auth.hookTokens.issue('s1')
    const matching = await hookPost('/api/hooks/stop', token, { sessionId: 's1' })
    const mismatching = await hookPost('/api/hooks/stop', token, { sessionId: 's2' })
    expect(matching.status).toBe(200)
    expect(await matching.json()).toEqual({ matches: true })
    expect(await mismatching.json()).toEqual({ matches: false })
  })

  it('treats the master token as matching any session', async () => {
    const res = await hookPost('/api/hooks/stop', TOKEN, { sessionId: 'anything' })
    expect(await res.json()).toEqual({ matches: true })
  })

  it('rejects a hook token on other paths and methods', async () => {
    const token = auth.hookTokens.issue('s1')
    expect((await request('/api/health', bearer(token))).status).toBe(401)
    expect((await hookPost('/api/tasks', token)).status).toBe(401)
    expect((await request('/api/hooks/stop', bearer(token), 'GET')).status).toBe(401)
    expect((await hookPost('/api/auth/ws-ticket', token)).status).toBe(401)
    expect((await hookPost('/api/hooks/stop/extra', token)).status).toBe(401)
    expect((await hookPost('/api/hooks/%2e%2e%2ftasks', token)).status).toBe(401)
  })

  it('rejects revoked, replaced and made-up hook tokens', async () => {
    const revoked = auth.hookTokens.issue('s1')
    auth.hookTokens.revoke('s1')
    const replaced = auth.hookTokens.issue('s2')
    auth.hookTokens.issue('s2')
    expect((await hookPost('/api/hooks/stop', revoked)).status).toBe(401)
    expect((await hookPost('/api/hooks/stop', replaced)).status).toBe(401)
    expect((await hookPost('/api/hooks/stop', 'f'.repeat(64))).status).toBe(401)
  })
})

describe('dev origins (SOMA_KANBAN_DEV_ORIGINS)', () => {
  const DEV_ORIGIN = 'http://localhost:5173'
  const DEV_HOST = 'localhost:5173'
  const devApp = createApp({ token: TOKEN, port: PORT, devOrigins: parseDevOrigins(`${DEV_ORIGIN},http://127.0.0.1:5173`) })
  const requestVia = (target: typeof app, headers: Record<string, string>) =>
    target.request(`http://127.0.0.1:${PORT}/api/health`, { headers: { ...bearer(TOKEN), ...headers } })

  it('returns 403 for a Vite Host/Origin when nothing is configured', async () => {
    expect((await requestVia(app, { Host: DEV_HOST })).status).toBe(403)
    expect((await requestVia(app, { Host: HOST, Origin: DEV_ORIGIN })).status).toBe(403)
  })

  it('allows the configured Host and Origin', async () => {
    expect((await requestVia(devApp, { Host: DEV_HOST, Origin: DEV_ORIGIN })).status).toBe(200)
    expect((await requestVia(devApp, { Host: '127.0.0.1:5173', Origin: 'http://127.0.0.1:5173' })).status).toBe(200)
  })

  it('still rejects hosts and origins that were not configured', async () => {
    expect((await requestVia(devApp, { Host: 'localhost:5174' })).status).toBe(403)
    expect((await requestVia(devApp, { Host: DEV_HOST, Origin: 'http://localhost:5174' })).status).toBe(403)
    expect((await requestVia(devApp, { Host: 'evil.com', Origin: DEV_ORIGIN })).status).toBe(403)
  })

  it('lets a websocket upgrade through only with the configured origin', () => {
    const verify = (devOrigins: readonly string[]) =>
      verifyUpgrade(
        { headers: { host: DEV_HOST, origin: DEV_ORIGIN }, url: '/ws?ticket=x' },
        { port: PORT, devOrigins, consumeTicket: () => true },
      )
    expect(verify([])).toEqual({ ok: false, status: 403 })
    expect(verify([DEV_ORIGIN])).toEqual({ ok: true })
  })

  it('treats unset or empty values as no extra origins', () => {
    expect(parseDevOrigins(undefined)).toEqual([])
    expect(parseDevOrigins('')).toEqual([])
  })

  it.each([
    '*',
    'http://*:5173',
    'http://evil.com:5173',
    'https://localhost:5173',
    'http://localhost',
    'http://localhost:0',
    'http://localhost:65536',
    'http://localhost:05173',
    'http://localhost:5173/',
    'http://localhost:5173/path',
    'http://user@localhost:5173',
    'http://localhost.evil.com:5173',
    'http://localhost:5173,http://evil.com:1',
  ])('rejects the invalid value %s', (value) => {
    expect(() => parseDevOrigins(value)).toThrow(/SOMA_KANBAN_DEV_ORIGINS/)
  })
})

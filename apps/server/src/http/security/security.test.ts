import { mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.js'
import { LAUNCH_CODE_TTL_MS, WS_TICKET_TTL_MS, createAuthContext } from './auth.js'
import { verifyUpgrade } from './upgrade.js'

const TOKEN = 'a'.repeat(64)
const PORT = 4317
const HOST = `127.0.0.1:${PORT}`
const ORIGIN = `http://127.0.0.1:${PORT}`

let clock = 1_000_000
const auth = createAuthContext({ token: TOKEN, port: PORT, now: () => clock })
const app = createApp({ token: TOKEN, port: PORT, auth })
app.get('/api/test-new-route', (c) => c.json({ secret: true }))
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

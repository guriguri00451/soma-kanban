import { mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.js'
import { verifyUpgrade } from './upgrade.js'

const TOKEN = 'a'.repeat(64)
const PORT = 4317
const HOST = `127.0.0.1:${PORT}`
const ORIGIN = `http://127.0.0.1:${PORT}`
const COOKIE = `soma_kanban_token=${TOKEN}`

const app = createApp({ token: TOKEN, port: PORT })
const request = (url: string, headers: Record<string, string> = {}, method = 'GET') =>
  app.request(`http://127.0.0.1:${PORT}${url}`, { method, headers: { Host: HOST, ...headers } })

describe('authentication', () => {
  it('returns 401 without a token', async () => {
    const res = await request('/api/health')
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ error: { code: 'unauthorized' } })
  })

  it('returns 401 with a wrong Bearer token', async () => {
    expect((await request('/api/health', { Authorization: 'Bearer wrong' })).status).toBe(401)
  })

  it('returns 401 when the Bearer token has a different length', async () => {
    expect((await request('/api/health', { Authorization: `Bearer ${TOKEN}x` })).status).toBe(401)
  })

  it('returns 200 with the correct Bearer token', async () => {
    expect((await request('/api/health', { Authorization: `Bearer ${TOKEN}` })).status).toBe(200)
  })

  it('returns 200 with the correct cookie', async () => {
    expect((await request('/api/health', { Cookie: COOKIE })).status).toBe(200)
  })

  it('returns 401 with a wrong cookie', async () => {
    expect((await request('/api/health', { Cookie: 'soma_kanban_token=nope' })).status).toBe(401)
  })

  it('returns 401 when the token is given in the query of /api', async () => {
    expect((await request(`/api/health?token=${TOKEN}`)).status).toBe(401)
  })
})

describe('GET /?token=', () => {
  it('redirects to / and sets an HttpOnly SameSite=Strict cookie for the correct token', async () => {
    const res = await request(`/?token=${TOKEN}`)
    const setCookie = res.headers.get('set-cookie') ?? ''

    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/')
    expect(setCookie).toContain(COOKIE)
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('SameSite=Strict')
    expect(setCookie).toContain('Path=/')
  })

  it('does not set a cookie for a wrong token', async () => {
    const res = await request('/?token=wrong')
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(res.status).not.toBe(302)
  })
})

describe('Host validation', () => {
  it.each(['evil.com', '127.0.0.1:9999', 'localhost.evil.com', 'localhost.evil.com:4317'])(
    'returns 403 for Host %s even with valid auth',
    async (host) => {
      const res = await request('/api/health', { Host: host, Authorization: `Bearer ${TOKEN}` })
      expect(res.status).toBe(403)
      expect(await res.json()).toMatchObject({ error: { code: 'forbidden' } })
    },
  )

  it('accepts localhost:<port>', async () => {
    const res = await request('/api/health', {
      Host: `localhost:${PORT}`,
      Authorization: `Bearer ${TOKEN}`,
    })
    expect(res.status).toBe(200)
  })

  it('checks Host before authentication', async () => {
    expect((await request('/api/health', { Host: 'evil.com' })).status).toBe(403)
  })

  it('does not issue a cookie on / for a bad Host', async () => {
    const res = await request(`/?token=${TOKEN}`, { Host: 'evil.com' })
    expect(res.status).toBe(403)
    expect(res.headers.get('set-cookie')).toBeNull()
  })
})

describe('Origin validation', () => {
  it.each(['http://evil.com', 'null', 'http://127.0.0.1:9999', 'http://localhost.evil.com:4317', ''])(
    'returns 403 for Origin "%s"',
    async (origin) => {
      const res = await request('/api/health', {
        Origin: origin,
        Authorization: `Bearer ${TOKEN}`,
      })
      expect(res.status).toBe(403)
    },
  )

  it('allows GET with the same Origin and a cookie', async () => {
    expect((await request('/api/health', { Origin: ORIGIN, Cookie: COOKIE })).status).toBe(200)
  })

  it('returns 403 for POST with only a cookie and no Origin', async () => {
    const res = await request('/api/anything', { Cookie: COOKIE }, 'POST')
    expect(res.status).toBe(403)
  })

  it('lets POST with Bearer and no Origin reach routing (404 from the unknown route)', async () => {
    const res = await request('/api/anything', { Authorization: `Bearer ${TOKEN}` }, 'POST')
    expect(res.status).toBe(404)
  })

  it('lets POST with a cookie and a valid Origin reach routing', async () => {
    const res = await request('/api/anything', { Cookie: COOKIE, Origin: ORIGIN }, 'POST')
    expect(res.status).toBe(404)
  })

  it('returns 401 for unauthenticated POST', async () => {
    expect((await request('/api/anything', {}, 'POST')).status).toBe(401)
  })

  it('does not return CORS headers', async () => {
    const res = await request('/api/health', { Origin: ORIGIN, Authorization: `Bearer ${TOKEN}` })
    expect([...res.headers.keys()].some((name) => name.startsWith('access-control-'))).toBe(false)
  })
})

describe('verifyUpgrade', () => {
  const config = { token: TOKEN, port: PORT }
  const valid = { host: HOST, origin: ORIGIN, cookie: COOKIE }

  it('accepts a valid request', () => {
    expect(verifyUpgrade({ headers: valid, url: '/ws' }, config)).toEqual({ ok: true })
  })

  it('returns 403 without Origin', () => {
    expect(verifyUpgrade({ headers: { ...valid, origin: undefined } }, config)).toEqual({ ok: false, status: 403 })
  })

  it('returns 403 for a bad Origin', () => {
    expect(verifyUpgrade({ headers: { ...valid, origin: 'http://evil.com' } }, config)).toEqual({ ok: false, status: 403 })
  })

  it('returns 401 without a cookie', () => {
    expect(verifyUpgrade({ headers: { ...valid, cookie: undefined } }, config)).toEqual({ ok: false, status: 401 })
  })

  it('returns 401 for a wrong cookie', () => {
    expect(verifyUpgrade({ headers: { ...valid, cookie: 'soma_kanban_token=x' } }, config)).toEqual({ ok: false, status: 401 })
  })

  it('returns 401 when only the query carries the token', () => {
    const headers = { host: HOST, origin: ORIGIN }
    expect(verifyUpgrade({ headers, url: `/ws?token=${TOKEN}` }, config)).toEqual({ ok: false, status: 401 })
  })

  it('returns 403 for a bad Host', () => {
    expect(verifyUpgrade({ headers: { ...valid, host: 'evil.com' } }, config)).toEqual({ ok: false, status: 403 })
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
      headers: { Host: HOST, Authorization: `Bearer ${TOKEN}` },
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
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN')
    const csp = res.headers.get('content-security-policy') ?? ''
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain('frame-src http://127.0.0.1:*')
    expect(csp).toContain('connect-src')
  })

  it('adds security headers to API responses too', async () => {
    const res = await request('/api/health')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  })
})

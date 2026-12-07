import { describe, expect, it } from 'vitest'
import { createApp } from './app.js'
import { createDevOriginProbe } from '../dev-origin-probe.js'

const TOKEN = 'a'.repeat(64)
const PORT = 4317
const HOST = `127.0.0.1:${PORT}`

describe('GET /api/health', () => {
  it('returns { ok: true } with a valid Bearer token', async () => {
    const app = createApp({ token: TOKEN, port: PORT })

    const res = await app.request('http://127.0.0.1:4317/api/health', {
      headers: { Host: HOST, Authorization: `Bearer ${TOKEN}` },
    })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
  })
})

describe('POST /api/dev/origin-probe', () => {
  const DEV_ORIGIN = 'http://localhost:5173'
  const probeRequest = (nonce: string) => ({
    method: 'POST',
    headers: { Host: 'localhost:5173', 'x-soma-kanban-probe': nonce },
  })

  it('requires authentication when no dev origin probe is configured (production)', async () => {
    const app = createApp({ token: TOKEN, port: PORT })

    const res = await app.request('http://127.0.0.1:4317/api/dev/origin-probe', {
      method: 'POST',
      headers: { Host: HOST, 'x-soma-kanban-probe': 'x' },
    })

    expect(res.status).toBe(401)
  })

  it('records an issued nonce without authentication in dev', async () => {
    const probe = createDevOriginProbe()
    const nonce = probe.issueNonce()
    const app = createApp({ token: TOKEN, port: PORT, devOrigins: [DEV_ORIGIN], devOriginProbe: probe })

    await app.request('http://localhost:5173/api/dev/origin-probe', probeRequest(nonce))

    expect(probe.hasReceived(nonce)).toBe(true)
  })

  it('answers 204 for an unknown nonce so the response does not reveal validity', async () => {
    const probe = createDevOriginProbe()
    const app = createApp({ token: TOKEN, port: PORT, devOrigins: [DEV_ORIGIN], devOriginProbe: probe })

    const res = await app.request('http://localhost:5173/api/dev/origin-probe', probeRequest('unknown'))

    expect(res.status).toBe(204)
  })
})

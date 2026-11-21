import { describe, expect, it } from 'vitest'
import { createApp } from './app.js'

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

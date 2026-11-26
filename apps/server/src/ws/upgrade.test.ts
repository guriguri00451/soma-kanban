import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WS_TICKET_TTL_MS } from '../http/security/auth.js'
import { WAIT, createHarness, type Harness } from './test-harness.js'

let harness: Harness
beforeEach(async () => { harness = await createHarness() })
afterEach(async () => { await harness.dispose() })

const statusOf = async (options: Parameters<Harness['attempt']>[0]) => {
  const result = await harness.attempt(options)
  return 'status' in result ? result.status : 101
}

describe('upgrade authentication', () => {
  it('accepts a valid ticket with a valid Origin and Host', async () => {
    const client = await harness.connect()
    expect(client.ws.readyState).toBe(1)
  })

  it('accepts localhost as the Host and Origin', async () => {
    const result = await harness.attempt({
      host: `localhost:${harness.port}`, origin: `http://localhost:${harness.port}`,
    })
    expect('client' in result).toBe(true)
  })

  it('rejects a missing ticket with 401', async () => {
    expect(await statusOf({ ticket: null })).toBe(401)
  })

  it('rejects a made-up ticket with 401', async () => {
    expect(await statusOf({ ticket: 'f'.repeat(32) })).toBe(401)
  })

  it('rejects a ticket that was already used with 401', async () => {
    const ticket = harness.issueTicket()
    await harness.connect({ ticket })
    expect(await statusOf({ ticket })).toBe(401)
  })

  it('rejects an expired ticket with 401', async () => {
    const ticket = harness.issueTicket()
    harness.clock.now += WS_TICKET_TTL_MS + 1
    expect(await statusOf({ ticket })).toBe(401)
  })

  it('rejects a missing Origin with 403', async () => {
    expect(await statusOf({ origin: null })).toBe(403)
  })

  it('rejects a foreign Origin with 403', async () => {
    expect(await statusOf({ origin: 'http://evil.example' })).toBe(403)
  })

  it('rejects a wrong Host with 403', async () => {
    expect(await statusOf({ host: 'evil.example' })).toBe(403)
  })

  it('rejects a path other than /ws with 400', async () => {
    expect(await statusOf({ path: '/api/ws' })).toBe(400)
  })

  it('does not consume the ticket when Origin or Host verification fails', async () => {
    const ticket = harness.issueTicket()
    expect(await statusOf({ ticket, origin: 'http://evil.example' })).toBe(403)
    expect(await statusOf({ ticket, host: 'evil.example' })).toBe(403)
    expect(await statusOf({ ticket, origin: null })).toBe(403)
    expect(await statusOf({ ticket })).toBe(101)
  })

  it('does not consume the ticket when the path is not /ws', async () => {
    const ticket = harness.issueTicket()
    expect(await statusOf({ ticket, path: '/other' })).toBe(400)
    expect(await statusOf({ ticket })).toBe(101)
  })
})

describe('connection limit', () => {
  it('rejects the 17th concurrent connection with 503 and accepts again after one closes', async () => {
    const clients = []
    for (let i = 0; i < 16; i += 1) clients.push(await harness.connect())

    expect(await statusOf({})).toBe(503)

    clients[0]!.ws.close()
    await clients[0]!.closed
    await vi.waitFor(() => { expect(harness.handle.stats().connections).toBe(15) }, WAIT)
    expect(await statusOf({})).toBe(101)
  })
})

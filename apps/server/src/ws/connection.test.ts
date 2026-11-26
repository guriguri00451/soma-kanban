import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@soma-kanban/shared'
import { WAIT, createHarness, isWellFormed, type Harness, type HarnessOptions } from './test-harness.js'

let harness: Harness
async function setup(options: HarnessOptions = {}): Promise<Harness> {
  harness = await createHarness(options)
  return harness
}
afterEach(async () => { await harness.dispose() })

const KEEP_ALIVE = 'setInterval(() => {}, 1000)'

describe('invalid client messages', () => {
  it('ignores 9 invalid messages, closes with 1008 on the 10th, and never logs their content', async () => {
    const logged: string[] = []
    for (const method of ['log', 'warn', 'error', 'info'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args.join(' ')))
    }
    await setup()
    const client = await harness.connect()
    const invalids: Array<string | Buffer> = [
      'SECRET-not-json{',
      JSON.stringify({ type: 'pty:input', sessionId: 1, data: 'SECRET-wrong-type' }),
      JSON.stringify({ type: 'SECRET-unknown-type' }),
      Buffer.from('SECRET-binary'),
      JSON.stringify(['SECRET-array']),
      JSON.stringify({ type: 'pty:resize', sessionId: 's', cols: 0, rows: 10 }),
      'null',
      '"SECRET-string"',
      '12345',
    ]
    for (const raw of invalids) client.ws.send(raw)
    client.ws.send(JSON.stringify({ type: 'pty:unsubscribe', sessionId: 'x' }))
    // 9 回では切れない: 続けて正常なメッセージが処理できる
    expect(client.ws.readyState).toBe(1)

    client.ws.send('SECRET-tenth')

    expect((await client.waitForClose()).code).toBe(1008)
    expect(logged.filter((line) => line.includes('SECRET'))).toEqual([])
    vi.restoreAllMocks()
  })
})

describe('global events', () => {
  const session: Session = { id: 's1', taskId: 't1', presetId: 'p1', status: 'running', startedAt: '2026-01-01T00:00:00.000Z' }

  it('delivers published events to every connected client but never pty:data to unsubscribed ones', async () => {
    await setup()
    const [first, second] = [await harness.connect(), await harness.connect()]
    const { events } = harness.services

    events.publish({ type: 'pty:data', sessionId: 'whatever', data: 'LEAK' })
    events.publish({ type: 'session:status', session })
    events.publish({ type: 'task:moved', taskId: 't1', column: 'review', order: 2 })
    events.publish({ type: 'play:state', play: { taskId: 't1', status: 'ready', port: 5173 } })
    events.publish({ type: 'notify', title: 'done', body: 'b', level: 'success', taskId: 't1' })

    for (const client of [first, second]) {
      await client.waitForMessage('notify')
      expect(client.messages.map((m) => m.type)).toEqual(['session:status', 'task:moved', 'play:state', 'notify'])
    }
  })

  it('delivers session:status when a real session exits', async () => {
    await setup()
    const client = await harness.connect()
    const started = harness.startNode(`process.exit(3)`)

    const message = await client.waitForMessage('session:status', (m) => m.session.status === 'exited')

    expect(message.session).toMatchObject({ id: started.id, exitCode: 3 })
  })
})

describe('large pty:data', () => {
  it('splits output over 1 MiB into ordered chunks that rejoin to the original, multibyte included', async () => {
    await setup({ ringBufferBytes: 16 * 1024 * 1024 })
    const session = harness.startNode(`
      const unit = 'あい🎉う'
      const block = unit.repeat(10000)
      for (let i = 0; i < 40; i += 1) process.stdout.write(block)
    `)
    await harness.waitForExit(session.id)
    const expected = harness.replayOf(session.id)
    expect(expected.length).toBeGreaterThan(1024 * 1024)
    const client = await harness.connect()

    client.subscribe(session.id)
    await client.waitUntil(() => client.ptyData(session.id).join('').length >= expected.length || undefined, 'all chunks')

    const chunks = client.ptyData(session.id)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.every((chunk) => chunk.length <= 1024 * 1024 && isWellFormed(chunk))).toBe(true)
    expect(chunks.join('')).toBe(expected)
  })
})

describe('backpressure', () => {
  it('closes a client that cannot keep up with 1013 and stops sending', async () => {
    await setup({ ringBufferBytes: 16 * 1024 * 1024, maxBufferedBytes: 1024 })
    const session = harness.startNode(`
      const block = 'x'.repeat(100000)
      for (let i = 0; i < 80; i += 1) process.stdout.write(block)
    `)
    await harness.waitForExit(session.id)
    const total = harness.replayOf(session.id).length
    const client = await harness.connect()
    client.ws.pause()

    client.subscribe(session.id)
    await vi.waitFor(() => { expect(harness.handle.stats().sessionSubscriptions).toBe(1) }, WAIT)
    client.ws.resume()

    expect((await client.waitForClose()).code).toBe(1013)
    expect(client.ptyData(session.id).join('').length).toBeLessThan(total)
    await vi.waitFor(() => { expect(harness.active).toEqual({ events: 0, sessions: 0 }) }, WAIT)
  })
})

describe('ping / pong', () => {
  it('terminates a connection that does not answer pings', async () => {
    await setup({ pingIntervalMs: 30 })
    const silent = await harness.connect({ autoPong: false })

    await silent.waitForClose()

    await vi.waitFor(() => { expect(harness.handle.stats().connections).toBe(0) }, WAIT)
  })

  it('keeps a connection that answers pings', async () => {
    await setup({ pingIntervalMs: 30 })
    const client = await harness.connect()

    await client.waitUntil(() => client.pingCount >= 5 || undefined, 'five pings')

    expect(client.ws.readyState).toBe(1)
  })
})

describe('subscription leaks', () => {
  it('releases session and event subscriptions when the client closes', async () => {
    await setup()
    const session = harness.startNode(`process.stdout.write('R'); ${KEEP_ALIVE}`)
    await harness.waitForOutput(session.id, 'R')
    const client = await harness.connect()
    client.subscribe(session.id)
    await client.waitForPtyText(session.id, 'R')
    expect(harness.active).toEqual({ events: 1, sessions: 1 })

    client.ws.close()

    await vi.waitFor(() => { expect(harness.active).toEqual({ events: 0, sessions: 0 }) }, WAIT)
    expect(harness.handle.stats()).toEqual({ connections: 0, sessionSubscriptions: 0, eventSubscriptions: 0 })
  })

  it('releases subscriptions when the connection drops abruptly', async () => {
    await setup()
    const session = harness.startNode(`process.stdout.write('R'); ${KEEP_ALIVE}`)
    await harness.waitForOutput(session.id, 'R')
    const client = await harness.connect()
    client.subscribe(session.id)
    await client.waitForPtyText(session.id, 'R')

    client.ws.terminate()

    await vi.waitFor(() => { expect(harness.active).toEqual({ events: 0, sessions: 0 }) }, WAIT)
  })

  it('does not accumulate listeners over many connect / disconnect cycles', async () => {
    await setup()
    const session = harness.startNode(`process.stdout.write('R'); ${KEEP_ALIVE}`)
    await harness.waitForOutput(session.id, 'R')

    for (let i = 0; i < 40; i += 1) {
      const client = await harness.connect()
      client.subscribe(session.id)
      await client.waitForPtyText(session.id, 'R')
      if (i % 2 === 0) client.ws.close()
      else client.ws.terminate()
      await client.closed
    }

    await vi.waitFor(() => { expect(harness.active).toEqual({ events: 0, sessions: 0 }) }, WAIT)
    expect(harness.handle.stats().connections).toBe(0)
  })
})

describe('close()', () => {
  it('closes every client with 1001 and refuses new upgrades', async () => {
    await setup()
    const clients = [await harness.connect(), await harness.connect(), await harness.connect()]

    await harness.handle.close()

    for (const client of clients) expect((await client.waitForClose()).code).toBe(1001)
    const result = await harness.attempt()
    expect(result).toEqual({ status: 503 })
    expect(harness.active).toEqual({ events: 0, sessions: 0 })
  })

  it('can be called more than once', async () => {
    await setup()
    await harness.connect()

    await Promise.all([harness.handle.close(), harness.handle.close()])
  })
})

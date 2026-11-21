import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerMessage } from '@soma-kanban/shared'
import { createWsClient } from './ws'

class MockWebSocket {
  static instances: MockWebSocket[] = []
  readyState = 0
  sent: string[] = []
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  constructor(public url: string) {
    MockWebSocket.instances.push(this)
  }
  send(data: string) {
    this.sent.push(data)
  }
  close() {
    this.readyState = 3
  }
  // --- test helpers ---
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  drop() {
    this.readyState = 3
    this.onclose?.()
  }
  receive(data: unknown) {
    this.onmessage?.({ data: typeof data === 'string' ? data : JSON.stringify(data) })
  }
}

const notify: ServerMessage = { type: 'notify', title: 't', body: 'b', level: 'info' }
const last = () => MockWebSocket.instances.at(-1)!

function setup() {
  const client = createWsClient({ url: 'ws://test/ws', WebSocketImpl: MockWebSocket as unknown as typeof WebSocket })
  return client
}

describe('WsClient', () => {
  beforeEach(() => {
    MockWebSocket.instances = []
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('reconnects with 500ms, 1s, 2s ... capped at 10s, and resets after a successful open', () => {
    const client = setup()
    client.connect()
    const delays: number[] = []
    for (let i = 0; i < 7; i++) {
      const before = MockWebSocket.instances.length
      last().drop()
      // 直前の待ち時間では張り直されず、ちょうどその時間で張り直される
      let elapsed = 0
      while (MockWebSocket.instances.length === before) {
        vi.advanceTimersByTime(1)
        elapsed += 1
      }
      delays.push(elapsed)
    }
    expect(delays).toEqual([500, 1000, 2000, 4000, 8000, 10000, 10000])

    last().open()
    last().drop()
    const count = MockWebSocket.instances.length
    vi.advanceTimersByTime(499)
    expect(MockWebSocket.instances).toHaveLength(count)
    vi.advanceTimersByTime(1)
    expect(MockWebSocket.instances).toHaveLength(count + 1)
  })

  it('does not reconnect after close()', () => {
    const client = setup()
    client.connect()
    last().open()

    client.close()
    last().drop()
    vi.advanceTimersByTime(60_000)

    expect(MockWebSocket.instances).toHaveLength(1)
  })

  it('cancels a pending reconnect when close() is called', () => {
    const client = setup()
    client.connect()
    last().drop()

    client.close()
    vi.advanceTimersByTime(60_000)

    expect(MockWebSocket.instances).toHaveLength(1)
  })

  it('resends pty:subscribe after reconnecting and not after unsubscribe', () => {
    const client = setup()
    client.connect()
    last().open()
    client.subscribe('s1')
    client.subscribe('s2')
    client.unsubscribe('s2')

    last().drop()
    vi.advanceTimersByTime(500)
    last().open()

    expect(last().sent.map((s) => JSON.parse(s))).toEqual([{ type: 'pty:subscribe', sessionId: 's1' }])
  })

  it('queues messages while disconnected and flushes them on open', () => {
    const client = setup()
    client.connect()

    client.send({ type: 'pty:input', sessionId: 's1', data: 'a' })
    expect(last().sent).toEqual([])
    last().open()

    expect(last().sent.map((s) => JSON.parse(s))).toEqual([{ type: 'pty:input', sessionId: 's1', data: 'a' }])
  })

  it('drops the oldest queued messages beyond 100', () => {
    const client = setup()
    client.connect()
    for (let i = 0; i < 101; i++) client.send({ type: 'pty:input', sessionId: 's1', data: String(i) })

    last().open()

    const sent = last().sent.map((s) => JSON.parse(s).data)
    expect(sent).toHaveLength(100)
    expect(sent[0]).toBe('1')
    expect(sent[99]).toBe('100')
  })

  it('delivers valid messages and discards invalid or non-JSON ones without leaking content', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const client = setup()
    const received: ServerMessage[] = []
    client.on((m) => received.push(m))
    client.connect()
    last().open()

    last().receive(notify)
    last().receive('not json {')
    last().receive({ type: 'notify', title: 'SECRET-TOKEN' }) // body/level 欠落
    last().receive({ type: 'unknown' })

    expect(received).toEqual([notify])
    expect(warn).toHaveBeenCalledTimes(3)
    expect(JSON.stringify(warn.mock.calls)).not.toContain('SECRET-TOKEN')
  })

  it('keeps delivering to other listeners when one throws', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const client = setup()
    const received: ServerMessage[] = []
    client.on(() => {
      throw new Error('boom')
    })
    client.on((m) => received.push(m))
    client.connect()
    last().open()

    last().receive(notify)

    expect(received).toEqual([notify])
  })

  it('stops delivering after the unsubscribe function is called', () => {
    const client = setup()
    const received: ServerMessage[] = []
    const off = client.on((m) => received.push(m))
    client.connect()
    last().open()

    off()
    last().receive(notify)

    expect(received).toEqual([])
  })

  it('reports connecting, open and closed statuses', () => {
    const client = setup()
    const statuses: string[] = []
    client.onStatus((s) => statuses.push(s))

    client.connect()
    last().open()
    last().drop()

    expect(statuses).toEqual(['connecting', 'open', 'closed'])
  })
})

describe('WsClient with tickets', () => {
  beforeEach(() => {
    MockWebSocket.instances = []
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const make = (issueTicket: () => Promise<string>, onUnauthorized?: () => void) =>
    createWsClient({
      url: 'ws://test/ws',
      WebSocketImpl: MockWebSocket as unknown as typeof WebSocket,
      issueTicket,
      onUnauthorized,
    })

  it('fetches a fresh ticket for every connection, including reconnects', async () => {
    let n = 0
    const issueTicket = vi.fn(async () => `t${++n}`)
    const client = make(issueTicket)

    client.connect()
    await vi.advanceTimersByTimeAsync(0)
    expect(last().url).toBe('ws://test/ws?ticket=t1')

    last().drop()
    await vi.advanceTimersByTimeAsync(500)
    expect(last().url).toBe('ws://test/ws?ticket=t2')
    expect(issueTicket).toHaveBeenCalledTimes(2)
  })

  it('does not issue a second ticket on a duplicate connect() while one is pending', async () => {
    const issueTicket = vi.fn(async () => 't')
    const client = make(issueTicket)

    client.connect()
    client.connect()
    await vi.advanceTimersByTimeAsync(0)

    expect(issueTicket).toHaveBeenCalledTimes(1)
    expect(MockWebSocket.instances).toHaveLength(1)
  })

  it('stops reconnecting and calls onUnauthorized when the ticket request is 401', async () => {
    const onUnauthorized = vi.fn()
    const issueTicket = vi.fn().mockRejectedValue(Object.assign(new Error('unauthorized'), { status: 401 }))
    const client = make(issueTicket, onUnauthorized)

    client.connect()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(issueTicket).toHaveBeenCalledTimes(1)
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
    expect(MockWebSocket.instances).toHaveLength(0)
  })

  it('retries with growing delays on other ticket errors', async () => {
    const onUnauthorized = vi.fn()
    const issueTicket = vi.fn().mockRejectedValue(new Error('network'))
    const client = make(issueTicket, onUnauthorized)

    client.connect()
    await vi.advanceTimersByTimeAsync(0)
    expect(issueTicket).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(499)
    expect(issueTicket).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(issueTicket).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(999)
    expect(issueTicket).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(issueTicket).toHaveBeenCalledTimes(3)
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  it('discards a ticket that arrives after close()', async () => {
    let resolve!: (ticket: string) => void
    const client = make(() => new Promise<string>((r) => (resolve = r)))

    client.connect()
    client.close()
    resolve('late')
    await vi.advanceTimersByTimeAsync(0)

    expect(MockWebSocket.instances).toHaveLength(0)
  })

  it('can connect again after a 401 stop', async () => {
    const issueTicket = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('unauthorized'), { status: 401 }))
      .mockResolvedValueOnce('t2')
    const client = make(issueTicket)

    client.connect()
    await vi.advanceTimersByTimeAsync(0)
    client.connect()
    await vi.advanceTimersByTimeAsync(0)

    expect(last().url).toBe('ws://test/ws?ticket=t2')
  })
})

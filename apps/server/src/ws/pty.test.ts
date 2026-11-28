import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WAIT, createHarness, type Harness } from './test-harness.js'

let harness: Harness
beforeEach(async () => { harness = await createHarness() })
afterEach(async () => { await harness.dispose() })

const KEEP_ALIVE = 'setInterval(() => {}, 1000)'
const ECHO_INPUT = `
  process.stdout.write('READY\\n')
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (d) => process.stdout.write('GOT[' + d.trim() + ']\\n'))
  ${KEEP_ALIVE}
`

/** 順序保証を使った同期点: 同じ接続の後続メッセージの応答が来たら、それまでのメッセージは処理済み */
async function syncVia(client: Awaited<ReturnType<Harness['connect']>>, sessionId: string, marker: string) {
  client.subscribe(sessionId)
  await client.waitForPtyText(sessionId, marker)
}

describe('pty:subscribe', () => {
  it('sends the replay as a single pty:data message', async () => {
    const session = harness.startNode(`process.stdout.write('HELLO-REPLAY'); ${KEEP_ALIVE}`)
    await harness.waitForOutput(session.id, 'HELLO-REPLAY')
    const client = await harness.connect()

    client.subscribe(session.id)
    await client.waitForPtyText(session.id, 'HELLO-REPLAY')

    expect(client.ptyData(session.id)).toHaveLength(1)
  })

  it('sends the replay only once when the same session is subscribed twice', async () => {
    const session = harness.startNode(ECHO_INPUT)
    await harness.waitForOutput(session.id, 'READY')
    const client = await harness.connect()

    client.subscribe(session.id)
    client.subscribe(session.id)
    client.send({ type: 'pty:input', sessionId: session.id, data: 'sync\n' })
    await client.waitForPtyText(session.id, 'GOT[sync]')

    const replays = client.ptyData(session.id).filter((data) => data.includes('READY'))
    expect(replays).toHaveLength(1)
    expect(harness.handle.stats().sessionSubscriptions).toBe(1)
  })

  it('has no gap and no duplicate between the replay and live output', async () => {
    const lineCount = 4000
    const session = harness.startNode(`
      let i = 0
      const tick = () => {
        for (let k = 0; k < 20; k += 1) process.stdout.write('L' + i++ + ';')
        if (i < ${lineCount}) setTimeout(tick, 2)
        else process.stdout.write('END')
      }
      tick()
    `)
    await harness.waitForOutput(session.id, 'L200;')
    const client = await harness.connect()

    client.subscribe(session.id)
    const text = await client.waitForPtyText(session.id, 'END')

    const numbers = [...text.matchAll(/L(\d+);/g)].map((match) => Number(match[1]))
    expect(numbers).toEqual(Array.from({ length: lineCount }, (_, index) => index))
    // 子が自然終了する瞬間に afterEach の shutdown が重なると、SessionManager の killProcessGroup が EPERM になる
    // （T-010a の既存の競合）。終了を待ってから片付ける
    await harness.waitForExit(session.id)
  })

  it('does nothing for a session that does not exist', async () => {
    const live = harness.startNode(ECHO_INPUT)
    await harness.waitForOutput(live.id, 'READY')
    const client = await harness.connect()

    client.subscribe('no-such-session')
    await syncVia(client, live.id, 'READY')

    expect(client.messages.every((m) => m.type === 'pty:data' && m.sessionId === live.id)).toBe(true)
    expect(harness.handle.stats().sessionSubscriptions).toBe(1)
  })

  it('delivers the replay of a session that has already exited', async () => {
    const session = harness.startNode(`process.stdout.write('FINISHED-OUTPUT')`)
    await harness.waitForExit(session.id)
    const client = await harness.connect()

    client.subscribe(session.id)

    await client.waitForPtyText(session.id, 'FINISHED-OUTPUT')
  })

  it('ignores subscriptions beyond 32 per connection', async () => {
    const exitedIds: string[] = []
    for (let i = 0; i < 32; i += 1) exitedIds.push(harness.startNode(`process.stdout.write('EXITED')`).id)
    await Promise.all(exitedIds.map((id) => harness.waitForExit(id)))
    const live = harness.startNode(ECHO_INPUT)
    await harness.waitForOutput(live.id, 'READY')
    const client = await harness.connect()

    for (const id of exitedIds) client.subscribe(id)
    client.subscribe(live.id) // 33 本目は無視される
    client.send({ type: 'pty:input', sessionId: live.id, data: 'late\n' })
    await harness.waitForOutput(live.id, 'GOT[late]')
    // 上限を超えた購読が受理されていれば、ここまでに live の出力が届いているはず。
    // 同じ接続の後続メッセージの応答が来た時点で、それ以前のメッセージは処理済み
    client.send({ type: 'pty:unsubscribe', sessionId: exitedIds[0]! })
    client.subscribe(exitedIds[0]!)
    await vi.waitFor(() => { expect(client.ptyData(exitedIds[0]!)).toHaveLength(2) }, WAIT)

    expect(client.ptyData(live.id)).toHaveLength(0)
    expect(harness.handle.stats().sessionSubscriptions).toBe(32)
  })
})

describe('pty:unsubscribe', () => {
  it('stops live output and ignores sessions that were not subscribed', async () => {
    const session = harness.startNode(ECHO_INPUT)
    const other = harness.startNode(ECHO_INPUT)
    await harness.waitForOutput(session.id, 'READY')
    await harness.waitForOutput(other.id, 'READY')
    const client = await harness.connect()
    await syncVia(client, session.id, 'READY')

    client.send({ type: 'pty:unsubscribe', sessionId: session.id })
    client.send({ type: 'pty:unsubscribe', sessionId: 'never-subscribed' })
    client.send({ type: 'pty:input', sessionId: session.id, data: 'after\n' })
    await harness.waitForOutput(session.id, 'GOT[after]')
    await syncVia(client, other.id, 'READY')

    expect(client.ptyData(session.id).join('')).not.toContain('GOT[after]')
    expect(harness.handle.stats().sessionSubscriptions).toBe(1)
  })
})

describe('pty:input', () => {
  it('delivers the input to the child process, even without a subscription', async () => {
    const session = harness.startNode(ECHO_INPUT)
    await harness.waitForOutput(session.id, 'READY')
    const client = await harness.connect()

    client.send({ type: 'pty:input', sessionId: session.id, data: 'ping-123\n' })

    await harness.waitForOutput(session.id, 'GOT[ping-123]')
  })

  it('calls noteUserInput so a waiting hook-driven session returns to running', async () => {
    const session = harness.startNode(ECHO_INPUT)
    await harness.waitForOutput(session.id, 'READY')
    harness.services.status.handleHook('stop', session.id)
    expect(harness.store.sessions.get(session.id)?.status).toBe('waiting')
    const client = await harness.connect()

    client.send({ type: 'pty:input', sessionId: session.id, data: 'go\n' })

    await vi.waitFor(() => { expect(harness.store.sessions.get(session.id)?.status).toBe('running') }, WAIT)
  })

  it('silently ignores input for exited and unknown sessions without closing the connection', async () => {
    const exited = harness.startNode(`process.stdout.write('BYE')`)
    await harness.waitForExit(exited.id)
    const live = harness.startNode(ECHO_INPUT)
    await harness.waitForOutput(live.id, 'READY')
    const client = await harness.connect()

    client.send({ type: 'pty:input', sessionId: exited.id, data: 'x' })
    client.send({ type: 'pty:input', sessionId: 'no-such-session', data: 'x' })
    await syncVia(client, live.id, 'READY')

    expect(client.ws.readyState).toBe(1)
    expect(client.messages.every((m) => m.type === 'pty:data')).toBe(true)
  })
})

describe('pty:input over 1MB', () => {
  it('is ignored without closing the connection', async () => {
    // 既定の maxPayload (1 MiB) だと JSON の包みだけで超えるため、SessionManager の 1MB 検査まで届くよう広げる
    await harness.dispose()
    harness = await createHarness({ maxPayloadBytes: 8 * 1024 * 1024 })
    const session = harness.startNode(ECHO_INPUT)
    await harness.waitForOutput(session.id, 'READY')
    const client = await harness.connect()

    client.send({ type: 'pty:input', sessionId: session.id, data: 'a'.repeat(1024 * 1024 + 1) })
    client.send({ type: 'pty:input', sessionId: session.id, data: 'ok\n' })
    client.subscribe(session.id)
    await client.waitForPtyText(session.id, 'GOT[ok]')

    expect(client.ws.readyState).toBe(1)
    expect(client.ptyData(session.id).join('')).not.toContain('aaaa')
  })
})

describe('pty:resize', () => {
  const RESIZE_SCRIPT = `
    process.stdout.on('resize', () => process.stdout.write('SIZE=' + process.stdout.columns + 'x' + process.stdout.rows + ';'))
    process.stdout.write('READY;')
    ${KEEP_ALIVE}
  `

  it('delivers the new size to the child process', async () => {
    const session = harness.startNode(RESIZE_SCRIPT)
    await harness.waitForOutput(session.id, 'READY;')
    const client = await harness.connect()
    client.subscribe(session.id)

    client.send({ type: 'pty:resize', sessionId: session.id, cols: 100, rows: 40 })

    await client.waitForPtyText(session.id, 'SIZE=100x40;')
  })

  it('ignores out-of-range sizes and unknown sessions', async () => {
    const session = harness.startNode(RESIZE_SCRIPT)
    await harness.waitForOutput(session.id, 'READY;')
    const client = await harness.connect()
    client.subscribe(session.id)

    client.send({ type: 'pty:resize', sessionId: session.id, cols: 0, rows: 40 })
    client.send({ type: 'pty:resize', sessionId: session.id, cols: 100, rows: 100_000 })
    client.send({ type: 'pty:resize', sessionId: 'no-such-session', cols: 80, rows: 24 })
    client.send({ type: 'pty:resize', sessionId: session.id, cols: 90, rows: 30 })

    const text = await client.waitForPtyText(session.id, 'SIZE=90x30;')
    // subscribe 直後の再描画要求でも resize が起きるので件数ではなく、範囲外の値が子に届いていないことを見る
    expect(text).not.toMatch(/SIZE=0x|x100000;/)
    expect(client.ws.readyState).toBe(1)
  })
})

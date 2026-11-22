import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { vi } from 'vitest'
import WebSocket, { type ClientOptions } from 'ws'
import { WS_PATH, WS_TICKET_PARAM, type ClientMessage, type ServerMessage, type Session } from '@soma-kanban/shared'
import { createAuthContext, type AuthContext } from '../http/security/auth.js'
import { createEventBus } from '../services.js'
import { SessionManager } from '../sessions/index.js'
import { StatusEngine, createNotifier } from '../status/index.js'
import { openStore, type Store } from '../store/index.js'
import { attachWebSocket, type WsHandle, type WsOptions, type WsServices } from './index.js'

export const WAIT = { timeout: 10_000, interval: 10 }
const EVENT_TIMEOUT_MS = 10_000

export interface Harness {
  port: number
  origin: string
  server: http.Server
  auth: AuthContext
  store: Store
  services: WsServices
  handle: WsHandle
  taskId: string
  /** events.subscribe / sessions.subscribe の、解除されていない購読の数 */
  active: { events: number; sessions: number }
  clock: { now: number }
  startNode(script: string, args?: string[]): Session
  waitForExit(sessionId: string): Promise<Session>
  /** サーバ側の直接購読。「WS に流れるはずの出力が既に出た」ことを待つのに使う */
  waitForOutput(sessionId: string, expected: string): Promise<void>
  /** 購読数に数えないサーバ側の直接読み取り */
  replayOf(sessionId: string): string
  connect(options?: ConnectOptions): Promise<TestClient>
  attempt(options?: ConnectOptions): Promise<AttemptResult>
  issueTicket(): string
  dispose(): Promise<void>
}

export interface HarnessOptions extends WsOptions {
  ringBufferBytes?: number
}

export interface ConnectOptions {
  ticket?: string | null
  /** null で Origin ヘッダを送らない */
  origin?: string | null
  host?: string
  path?: string
  autoPong?: boolean
}

export type AttemptResult = { status: number } | { client: TestClient }

export async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'soma-ws-')))
  const store = openStore({ home: path.join(root, 'home') })
  const projectPath = path.join(root, 'project')
  fs.mkdirSync(projectPath)
  const project = store.projects.create({ name: 'p', path: projectPath, source: 'manual' })
  const taskId = store.tasks.create({ projectId: project.id, title: 't' }).id

  const server = http.createServer((_req, res) => void res.writeHead(404).end())
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  const clock = { now: 1_000_000 }
  const auth = createAuthContext({ token: 'a'.repeat(64), port, now: () => clock.now })

  const events = createEventBus()
  const sessions = new SessionManager({
    store, serverUrl: `http://127.0.0.1:${port}`, hookTokens: auth.hookTokens,
    ringBufferBytes: options.ringBufferBytes,
  })
  const status = new StatusEngine({ store, sessions, notifier: createNotifier({ enableMac: false }) })
  sessions.onStatus((session) => events.publish({ type: 'session:status', session }))
  status.start()

  const active = { events: 0, sessions: 0 }
  const countedEvents: WsServices['events'] = {
    publish: (message) => events.publish(message),
    subscribe(listener) {
      active.events += 1
      const unsubscribe = events.subscribe(listener)
      let isActive = true
      return () => {
        unsubscribe()
        if (isActive) active.events -= 1
        isActive = false
      }
    },
  }
  const countedSessions = Object.create(sessions) as SessionManager
  countedSessions.subscribe = (sessionId, listener) => {
    const subscription = sessions.subscribe(sessionId, listener)
    active.sessions += 1
    let isActive = true
    return {
      replay: subscription.replay,
      unsubscribe: () => {
        subscription.unsubscribe()
        if (isActive) active.sessions -= 1
        isActive = false
      },
    }
  }
  const services: WsServices = { events: countedEvents, sessions: countedSessions, status }
  const handle = attachWebSocket(server, services, auth, options)
  const origin = `http://127.0.0.1:${port}`
  const clients = new Set<TestClient>()

  function clientOptions(connectOptions: ConnectOptions): { url: string; options: ClientOptions } {
    const ticket = connectOptions.ticket === undefined ? auth.issueWsTicket() : connectOptions.ticket
    const query = ticket === null ? '' : `?${WS_TICKET_PARAM}=${encodeURIComponent(ticket)}`
    const headers: Record<string, string> = {}
    if (connectOptions.host !== undefined) headers.Host = connectOptions.host
    const wsOptions: ClientOptions = { headers, autoPong: connectOptions.autoPong ?? true }
    if (connectOptions.origin !== null) wsOptions.origin = connectOptions.origin ?? origin
    return { url: `ws://127.0.0.1:${port}${connectOptions.path ?? WS_PATH}${query}`, options: wsOptions }
  }

  const harness: Harness = {
    port, origin, server, auth, store, services, handle, taskId, active, clock,
    startNode(script, args = []) {
      const preset = store.presets.create({
        name: 'node', command: process.execPath, args: ['-e', script, ...args], env: {},
      })
      return sessions.start({ taskId, presetId: preset.id })
    },
    waitForExit: (sessionId) =>
      vi.waitFor(() => {
        const session = store.sessions.get(sessionId)
        if (session?.status !== 'exited') throw new Error('not exited yet')
        return session
      }, WAIT),
    async waitForOutput(sessionId, expected) {
      let text = ''
      const subscription = sessions.subscribe(sessionId, (event) => { if (event.type === 'data') text += event.data })
      text = subscription.replay
      try {
        await vi.waitFor(() => { if (!text.includes(expected)) throw new Error(`no "${expected}" yet`) }, WAIT)
      } finally {
        subscription.unsubscribe()
      }
    },
    replayOf(sessionId) {
      const subscription = sessions.subscribe(sessionId, () => {})
      subscription.unsubscribe()
      return subscription.replay
    },
    async attempt(connectOptions = {}) {
      const { url, options: wsOptions } = clientOptions(connectOptions)
      const socket = new WebSocket(url, wsOptions)
      return new Promise<AttemptResult>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('connect attempt timed out')), EVENT_TIMEOUT_MS)
        socket.once('unexpected-response', (_req, res) => {
          clearTimeout(timer)
          res.resume()
          resolve({ status: res.statusCode ?? 0 })
        })
        socket.once('open', () => {
          clearTimeout(timer)
          const client = new TestClient(socket)
          clients.add(client)
          resolve({ client })
        })
        socket.once('error', (error) => {
          clearTimeout(timer)
          reject(error)
        })
      })
    },
    async connect(connectOptions = {}) {
      const result = await harness.attempt(connectOptions)
      if (!('client' in result)) throw new Error(`upgrade was rejected with ${result.status}`)
      return result.client
    },
    issueTicket: () => auth.issueWsTicket(),
    async dispose() {
      for (const client of clients) client.ws.terminate()
      await handle.close()
      await sessions.shutdown()
      status.stop()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      server.closeAllConnections()
      store.close()
      fs.rmSync(root, { recursive: true, force: true })
    },
  }
  return harness
}

export class TestClient {
  readonly messages: ServerMessage[] = []
  readonly closed: Promise<{ code: number }>
  pingCount = 0
  private readonly waiters = new Set<() => void>()

  constructor(readonly ws: WebSocket) {
    ws.on('message', (raw) => {
      this.messages.push(JSON.parse(raw.toString()) as ServerMessage)
      for (const wake of [...this.waiters]) wake()
    })
    ws.on('ping', () => {
      this.pingCount += 1
      for (const wake of [...this.waiters]) wake()
    })
    this.closed = new Promise((resolve) => ws.once('close', (code) => resolve({ code })))
  }

  send(message: ClientMessage): void {
    this.ws.send(JSON.stringify(message))
  }

  subscribe(sessionId: string): void {
    this.send({ type: 'pty:subscribe', sessionId })
  }

  /** 条件が真になるまで、メッセージ（または ping）が届くたびに評価する。固定待ちは使わない */
  waitUntil<T>(check: () => T | undefined | false, description: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const evaluate = (): boolean => {
        const result = check()
        if (result === undefined || result === false) return false
        cleanup()
        resolve(result)
        return true
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(new Error(`timed out waiting for ${description}`))
      }, EVENT_TIMEOUT_MS)
      const cleanup = () => {
        clearTimeout(timer)
        this.waiters.delete(evaluate)
      }
      this.waiters.add(evaluate)
      evaluate()
    })
  }

  waitForMessage<T extends ServerMessage['type']>(
    type: T,
    predicate: (message: Extract<ServerMessage, { type: T }>) => boolean = () => true,
  ): Promise<Extract<ServerMessage, { type: T }>> {
    return this.waitUntil(
      () => this.messages.find((m): m is Extract<ServerMessage, { type: T }> => m.type === type && predicate(m as never)),
      `a "${type}" message`,
    )
  }

  ptyData(sessionId: string): string[] {
    return this.messages.flatMap((m) => (m.type === 'pty:data' && m.sessionId === sessionId ? [m.data] : []))
  }

  waitForPtyText(sessionId: string, expected: string): Promise<string> {
    return this.waitUntil(() => {
      const text = this.ptyData(sessionId).join('')
      return text.includes(expected) ? text : undefined
    }, `pty text "${expected}"`)
  }

  waitForClose(): Promise<{ code: number }> {
    return Promise.race([
      this.closed,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timed out waiting for close')), EVENT_TIMEOUT_MS).unref()),
    ])
  }
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

/** lib に String.prototype.isWellFormed が無いので自前で判定する */
export const isWellFormed = (text: string): boolean => !LONE_SURROGATE.test(text)

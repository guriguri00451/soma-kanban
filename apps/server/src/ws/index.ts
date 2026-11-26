import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WS_PATH } from '@soma-kanban/shared'
import { WebSocketServer, type WebSocket } from 'ws'
import type { AuthContext } from '../http/security/auth.js'
import { verifyUpgrade } from '../http/security/upgrade.js'
import type { AppServices } from '../services.js'
import { WsConnection, type ConnectionLimits } from './connection.js'

export type { ConnectionLimits }

export type WsServices = Pick<AppServices, 'events' | 'sessions' | 'status'>

export interface WsOptions extends Partial<ConnectionLimits> {
  /** 同時接続数の上限。既定 16 */
  maxConnections?: number
  /** 1 メッセージの最大バイト数。既定 1 MiB */
  maxPayloadBytes?: number
  /** ping の間隔。既定 30 秒 */
  pingIntervalMs?: number
  /** close() で 1001 を送った後、相手の応答を待つ上限。超えたら terminate する */
  closeTimeoutMs?: number
}

export interface WsHandle {
  /** 新規アップグレードを止め、全接続を 1001 で閉じる。何度呼んでも同じ Promise を返す */
  close(): Promise<void>
  /** リーク検査用 */
  stats(): { connections: number; sessionSubscriptions: number; eventSubscriptions: number }
}

const DEFAULT_MAX_CONNECTIONS = 16
const DEFAULT_MAX_PAYLOAD_BYTES = 1024 * 1024
const DEFAULT_PING_INTERVAL_MS = 30_000
const DEFAULT_CLOSE_TIMEOUT_MS = 2_000

const STATUS_TEXT: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  503: 'Service Unavailable',
}

function rejectUpgrade(socket: Duplex, status: number): void {
  socket.on('error', () => {})
  socket.end(`HTTP/1.1 ${status} ${STATUS_TEXT[status] ?? 'Error'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
}

export function attachWebSocket(
  server: Pick<Server, 'on' | 'off'>,
  services: WsServices,
  auth: Pick<AuthContext, 'port' | 'consumeTicket'> & Partial<Pick<AuthContext, 'devOrigins'>>,
  options: WsOptions = {},
): WsHandle {
  const maxConnections = options.maxConnections ?? DEFAULT_MAX_CONNECTIONS
  const pingIntervalMs = options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS
  const closeTimeoutMs = options.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES,
    perMessageDeflate: false,
  })
  const connections = new Set<WsConnection>()
  // handleUpgrade の完了前のソケット。上限判定で数え漏らすと、同時アップグレードで上限を超えられる
  const pendingSockets = new Set<Duplex>()
  let isClosing = false

  function onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => {})
    if (isClosing) return rejectUpgrade(socket, 503)
    let pathname: string
    try {
      pathname = new URL(req.url ?? '', 'http://localhost').pathname
    } catch {
      return rejectUpgrade(socket, 400)
    }
    if (pathname !== WS_PATH) return rejectUpgrade(socket, 400)

    // 先に検証する。成功した接続だけがチケットを消費する（Host/Origin で弾いたときは消費されない）
    const verdict = verifyUpgrade(req, { port: auth.port, devOrigins: auth.devOrigins, consumeTicket: auth.consumeTicket })
    if (!verdict.ok) return rejectUpgrade(socket, verdict.status)

    if (connections.size + pendingSockets.size >= maxConnections) return rejectUpgrade(socket, 503)

    pendingSockets.add(socket)
    socket.once('close', () => pendingSockets.delete(socket))
    wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
      pendingSockets.delete(socket)
      const connection = new WsConnection(ws, services, options)
      connections.add(connection)
      ws.once('close', () => connections.delete(connection))
    })
  }
  server.on('upgrade', onUpgrade)

  const pingTimer = setInterval(() => {
    for (const connection of connections) connection.pingOrTerminate()
  }, pingIntervalMs)
  pingTimer.unref()

  let closing: Promise<void> | undefined
  async function runClose(): Promise<void> {
    isClosing = true
    clearInterval(pingTimer)
    const closed = [...connections].map((connection) => connection.closeGracefully(1001, closeTimeoutMs))
    for (const socket of pendingSockets) socket.destroy()
    await Promise.all(closed)
    await new Promise<void>((resolve) => wss.close(() => resolve()))
  }

  return {
    close: () => (closing ??= runClose()),
    stats() {
      let sessionSubscriptions = 0
      let eventSubscriptions = 0
      for (const connection of connections) {
        sessionSubscriptions += connection.sessionSubscriptionCount
        eventSubscriptions += connection.hasEventSubscription ? 1 : 0
      }
      return { connections: connections.size, sessionSubscriptions, eventSubscriptions }
    },
  }
}

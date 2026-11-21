import { WS_PATH, WS_TICKET_PARAM, isServerMessage, type ClientMessage, type ServerMessage } from '@soma-kanban/shared'

export type WsStatus = 'connecting' | 'open' | 'closed'

export interface WsClient {
  connect(): void
  close(): void
  /** 接続中でなければキューに積み、接続したら送る */
  send(message: ClientMessage): void
  /** 再接続したら自動で再送する */
  subscribe(sessionId: string): void
  unsubscribe(sessionId: string): void
  on(listener: (message: ServerMessage) => void): () => void
  onStatus(listener: (status: WsStatus) => void): () => void
}

export const RECONNECT_BASE_MS = 500
export const RECONNECT_MAX_MS = 10_000
export const SEND_QUEUE_LIMIT = 100

// WebSocket.OPEN。モックの実装でも静的定数に依存しないよう数値で持つ
const READY_STATE_OPEN = 1

function defaultUrl(): string {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${scheme}//${location.host}${WS_PATH}`
}

export interface WsClientOptions {
  url?: string
  WebSocketImpl?: typeof WebSocket
  /** 接続（再接続を含む）のたびに呼び、1 回限りのチケットを返す。省略時はチケットなしで接続する */
  issueTicket?: () => Promise<string>
  /** チケット取得が 401 のとき（再接続は止める） */
  onUnauthorized?: () => void
}

const isUnauthorized = (error: unknown): boolean => (error as { status?: unknown } | null)?.status === 401

function withTicket(url: string, ticket: string): string {
  return `${url}${url.includes('?') ? '&' : '?'}${WS_TICKET_PARAM}=${encodeURIComponent(ticket)}`
}

export function createWsClient(options: WsClientOptions = {}): WsClient {
  const messageListeners = new Set<(message: ServerMessage) => void>()
  const statusListeners = new Set<(status: WsStatus) => void>()
  const subscribed = new Set<string>()
  let queue: ClientMessage[] = []

  let socket: WebSocket | null = null
  let status: WsStatus = 'closed'
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let retryCount = 0
  // close() 後と、未接続のままの二重 connect() を区別する
  let isClosedByUser = true
  // チケット取得中。二重 connect() で取得が重複しないことと、close() 後の結果を捨てることに使う
  let isIssuingTicket = false
  let connectionEpoch = 0

  function setStatus(next: WsStatus): void {
    status = next
    for (const listener of [...statusListeners]) {
      try {
        listener(next)
      } catch (error) {
        console.error('ws status listener threw', error)
      }
    }
  }

  function dispatch(message: ServerMessage): void {
    for (const listener of [...messageListeners]) {
      try {
        listener(message)
      } catch (error) {
        console.error('ws message listener threw', error)
      }
    }
  }

  function handleRaw(raw: unknown): void {
    if (typeof raw !== 'string') {
      console.warn('ws: ignored non-text message')
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      console.warn('ws: ignored message that is not JSON')
      return
    }
    if (!isServerMessage(parsed)) {
      // 中身には token 等が含まれ得るので型名だけ出す
      const type = (parsed as { type?: unknown } | null)?.type
      console.warn(`ws: ignored invalid message (type=${typeof type === 'string' ? type : 'unknown'})`)
      return
    }
    dispatch(parsed)
  }

  function rawSend(message: ClientMessage): void {
    socket?.send(JSON.stringify(message))
  }

  function scheduleReconnect(): void {
    if (isClosedByUser || reconnectTimer !== null) return
    const delay = Math.min(RECONNECT_BASE_MS * 2 ** retryCount, RECONNECT_MAX_MS)
    retryCount += 1
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      open()
    }, delay)
  }

  function open(): void {
    const { issueTicket } = options
    if (!issueTicket) {
      openSocket(options.url ?? defaultUrl())
      return
    }
    const epoch = connectionEpoch
    isIssuingTicket = true
    setStatus('connecting')
    issueTicket().then(
      (ticket) => {
        if (epoch !== connectionEpoch) return
        isIssuingTicket = false
        openSocket(withTicket(options.url ?? defaultUrl(), ticket))
      },
      (error: unknown) => {
        if (epoch !== connectionEpoch) return
        isIssuingTicket = false
        setStatus('closed')
        // 認証が切れているので何度試しても無駄。再開は connect() をやり直す
        if (isUnauthorized(error)) {
          isClosedByUser = true
          options.onUnauthorized?.()
          return
        }
        scheduleReconnect()
      },
    )
  }

  function openSocket(url: string): void {
    const Impl = options.WebSocketImpl ?? globalThis.WebSocket
    const ws = new Impl(url)
    socket = ws
    setStatus('connecting')

    ws.onopen = () => {
      if (socket !== ws) return
      retryCount = 0
      setStatus('open')
      for (const sessionId of subscribed) rawSend({ type: 'pty:subscribe', sessionId })
      const pending = queue
      queue = []
      for (const message of pending) rawSend(message)
    }
    ws.onmessage = (event) => {
      if (socket === ws) handleRaw(event.data)
    }
    ws.onclose = () => {
      // 古いソケットの close が新しい接続の状態を壊さないようにする
      if (socket !== ws) return
      socket = null
      setStatus('closed')
      scheduleReconnect()
    }
    // エラー後は必ず close が来るので、再接続は onclose に一本化する
    ws.onerror = () => {}
  }

  function isOpen(): boolean {
    return socket !== null && socket.readyState === READY_STATE_OPEN
  }

  function send(message: ClientMessage): void {
    if (isOpen()) {
      rawSend(message)
      return
    }
    queue.push(message)
    if (queue.length > SEND_QUEUE_LIMIT) queue = queue.slice(queue.length - SEND_QUEUE_LIMIT)
  }

  return {
    connect() {
      isClosedByUser = false
      if (socket || reconnectTimer !== null || isIssuingTicket) return
      open()
    },
    close() {
      isClosedByUser = true
      connectionEpoch += 1
      isIssuingTicket = false
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
      retryCount = 0
      const current = socket
      socket = null
      current?.close()
      if (status !== 'closed') setStatus('closed')
    },
    send,
    subscribe(sessionId) {
      subscribed.add(sessionId)
      // 未接続なら onopen の再送に任せる。キューにも積むと二重送信になる
      if (isOpen()) rawSend({ type: 'pty:subscribe', sessionId })
    },
    unsubscribe(sessionId) {
      subscribed.delete(sessionId)
      if (isOpen()) rawSend({ type: 'pty:unsubscribe', sessionId })
    },
    on(listener) {
      messageListeners.add(listener)
      return () => messageListeners.delete(listener)
    },
    onStatus(listener) {
      statusListeners.add(listener)
      return () => statusListeners.delete(listener)
    },
  }
}

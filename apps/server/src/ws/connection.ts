import { isClientMessage, type ClientMessage, type ServerMessage } from '@soma-kanban/shared'
import type { RawData, WebSocket } from 'ws'
import { SessionNotRunningError } from '../sessions/index.js'
import type { WsServices } from './index.js'
import { splitByLength } from './chunk.js'

export interface ConnectionLimits {
  /** ws.bufferedAmount がこれを超えたら 1013 で閉じる。既定 8 MiB */
  maxBufferedBytes: number
  /** 1 接続あたりの pty 購読数。既定 32 */
  maxSubscriptions: number
  /** 不正メッセージがこの回数に達したら 1008 で閉じる。既定 10 */
  maxInvalidMessages: number
}

const DEFAULT_LIMITS: ConnectionLimits = {
  maxBufferedBytes: 8 * 1024 * 1024,
  maxSubscriptions: 32,
  maxInvalidMessages: 10,
}

const CLOSE_POLICY_VIOLATION = 1008
const CLOSE_TRY_AGAIN_LATER = 1013
// 1013 を送っても、読まない相手には届かない。メモリを持ち続けないよう、一定時間で切り捨てる
const SLOW_CLIENT_GRACE_MS = 5_000
const WS_OPEN = 1

/** 1 本の WS 接続。購読・イベント配信・バックプレッシャを持ち、閉じたら全購読を解除する */
export class WsConnection {
  private readonly limits: ConnectionLimits
  private readonly sessionUnsubscribers = new Map<string, () => void>()
  private readonly unsubscribeEvents: () => void
  private invalidCount = 0
  private isAlive = true
  private isCleanedUp = false
  private readonly closed: Promise<void>

  constructor(
    private readonly ws: WebSocket,
    private readonly services: WsServices,
    limits: Partial<ConnectionLimits>,
  ) {
    this.limits = {
      maxBufferedBytes: limits.maxBufferedBytes ?? DEFAULT_LIMITS.maxBufferedBytes,
      maxSubscriptions: limits.maxSubscriptions ?? DEFAULT_LIMITS.maxSubscriptions,
      maxInvalidMessages: limits.maxInvalidMessages ?? DEFAULT_LIMITS.maxInvalidMessages,
    }
    this.closed = new Promise((resolve) => ws.once('close', () => resolve()))
    ws.on('message', (data, isBinary) => this.handleMessage(data, isBinary))
    ws.on('pong', () => { this.isAlive = true })
    ws.on('close', () => this.cleanup())
    // エラーの後に close が来ない経路があっても購読を残さない
    ws.on('error', (error) => {
      console.error('[ws] connection error:', error.name)
      this.cleanup()
      ws.terminate()
    })
    this.unsubscribeEvents = services.events.subscribe((message) => {
      // pty:data は購読したクライアントにだけ送る
      if (message.type !== 'pty:data') this.send(message)
    })
  }

  get sessionSubscriptionCount(): number {
    return this.sessionUnsubscribers.size
  }

  get hasEventSubscription(): boolean {
    return !this.isCleanedUp
  }

  pingOrTerminate(): void {
    if (!this.isAlive) {
      this.ws.terminate()
      return
    }
    this.isAlive = false
    try {
      this.ws.ping()
    } catch {
      this.ws.terminate()
    }
  }

  closeGracefully(code: number, timeoutMs: number): Promise<void> {
    if (this.ws.readyState === WS_OPEN) this.ws.close(code)
    const timer = setTimeout(() => this.ws.terminate(), timeoutMs)
    timer.unref()
    return this.closed.finally(() => clearTimeout(timer))
  }

  private cleanup(): void {
    if (this.isCleanedUp) return
    this.isCleanedUp = true
    this.unsubscribeEvents()
    for (const unsubscribe of this.sessionUnsubscribers.values()) unsubscribe()
    this.sessionUnsubscribers.clear()
  }

  private handleMessage(raw: RawData, isBinary: boolean): void {
    const message = isBinary ? undefined : parseClientMessage(raw)
    if (!message) return this.noteInvalid()
    try {
      this.dispatch(message)
    } catch (error) {
      // メッセージの中身は出さない。想定外の例外でもプロセスを落とさない
      console.error('[ws] failed to handle a client message:', error instanceof Error ? error.name : 'unknown')
    }
  }

  private noteInvalid(): void {
    this.invalidCount += 1
    if (this.invalidCount >= this.limits.maxInvalidMessages && this.ws.readyState === WS_OPEN) {
      this.closeGracefully(CLOSE_POLICY_VIOLATION, SLOW_CLIENT_GRACE_MS)
    }
  }

  private dispatch(message: ClientMessage): void {
    switch (message.type) {
      case 'pty:subscribe':
        return this.subscribe(message.sessionId)
      case 'pty:unsubscribe':
        this.sessionUnsubscribers.get(message.sessionId)?.()
        this.sessionUnsubscribers.delete(message.sessionId)
        return
      case 'pty:input':
        return ignoringSessionErrors(() => {
          this.services.sessions.write(message.sessionId, message.data)
          this.services.status.noteUserInput(message.sessionId)
        })
      case 'pty:resize':
        return ignoringSessionErrors(() =>
          this.services.sessions.resize(message.sessionId, message.cols, message.rows))
    }
  }

  /** 冪等。再接続のたびに同じ subscribe が 2 回届くので、replay は最初の 1 回だけ送る */
  private subscribe(sessionId: string): void {
    if (this.sessionUnsubscribers.has(sessionId)) return
    if (this.sessionUnsubscribers.size >= this.limits.maxSubscriptions) return
    let subscription: { replay: string; unsubscribe: () => void }
    try {
      // subscribe は replay の取得と購読開始を同期的に行う。この関数が返るまで data は割り込まないので、
      // replay を先に送れば、ライブ出力との間に欠落も重複も出ない
      subscription = this.services.sessions.subscribe(sessionId, (event) => {
        if (event.type === 'data') this.sendPtyData(sessionId, event.data)
      })
    } catch (error) {
      if (error instanceof SessionNotRunningError) return
      throw error
    }
    this.sessionUnsubscribers.set(sessionId, subscription.unsubscribe)
    if (subscription.replay !== '') {
      this.sendPtyData(sessionId, subscription.replay)
      ignoringSessionErrors(() => this.services.sessions.requestRepaint(sessionId))
    }
  }

  private sendPtyData(sessionId: string, data: string): void {
    for (const chunk of splitByLength(data)) {
      if (!this.send({ type: 'pty:data', sessionId, data: chunk })) return
    }
  }

  /** 送れたら true。上限超過・閉じかけのときは false */
  private send(message: ServerMessage): boolean {
    if (this.ws.readyState !== WS_OPEN) return false
    this.ws.send(JSON.stringify(message), (error) => {
      if (error) this.ws.terminate()
    })
    if (this.ws.bufferedAmount > this.limits.maxBufferedBytes) {
      // 以降 readyState が OPEN でなくなるので、追加の送信でメモリは増えない
      this.closeGracefully(CLOSE_TRY_AGAIN_LATER, SLOW_CLIENT_GRACE_MS)
      return false
    }
    return true
  }
}

function parseClientMessage(raw: RawData): ClientMessage | undefined {
  try {
    const parsed: unknown = JSON.parse(raw.toString())
    return isClientMessage(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

// 画面にはエラーを返さない。範囲外・終了済み・存在しないセッションへの操作は単に無視する
function ignoringSessionErrors(action: () => void): void {
  try {
    action()
  } catch (error) {
    if (error instanceof SessionNotRunningError || error instanceof RangeError) return
    throw error
  }
}

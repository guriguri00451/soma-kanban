import { vi } from 'vitest'
import type { ClientMessage, ServerMessage } from '@soma-kanban/shared'
import type { WsClient, WsStatus } from '../../lib/api/ws'

export interface FakeWs extends WsClient {
  sent: ClientMessage[]
  subscribed: string[]
  unsubscribed: string[]
  emit(message: ServerMessage): void
  setStatus(status: WsStatus): void
}

export function createFakeWs(): FakeWs {
  const messageListeners = new Set<(message: ServerMessage) => void>()
  const statusListeners = new Set<(status: WsStatus) => void>()
  const ws: FakeWs = {
    sent: [],
    subscribed: [],
    unsubscribed: [],
    connect: vi.fn(),
    close: vi.fn(),
    send(message) {
      ws.sent.push(message)
    },
    subscribe(sessionId) {
      ws.subscribed.push(sessionId)
    },
    unsubscribe(sessionId) {
      ws.unsubscribed.push(sessionId)
    },
    on(listener) {
      messageListeners.add(listener)
      return () => messageListeners.delete(listener)
    },
    onStatus(listener) {
      statusListeners.add(listener)
      return () => statusListeners.delete(listener)
    },
    emit(message) {
      for (const listener of [...messageListeners]) listener(message)
    },
    setStatus(status) {
      for (const listener of [...statusListeners]) listener(status)
    },
  }
  return ws
}

/** jsdom はレイアウトしないので、clientWidth/Height を差し替えて「見えている／いない」を作る */
export function stubElementSize(size: { width: number; height: number }): () => void {
  const originalWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
  const originalHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => size.width })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => size.height })
  return () => {
    if (originalWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalWidth)
    if (originalHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalHeight)
  }
}

export class FakeResizeObserver {
  static instances: FakeResizeObserver[] = []
  constructor(private readonly callback: () => void) {
    FakeResizeObserver.instances.push(this)
  }
  observe = vi.fn()
  disconnect = vi.fn()
  trigger(): void {
    this.callback()
  }
}

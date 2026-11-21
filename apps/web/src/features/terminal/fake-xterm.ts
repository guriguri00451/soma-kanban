import { vi } from 'vitest'

/** テスト専用。xterm.js は DOM/canvas 前提で jsdom では動かないので、呼び出しだけを記録する偽物に差し替える */
type Listener<T> = (value: T) => void

export class FakeTerminal {
  static instances: FakeTerminal[] = []
  static reset(): void {
    FakeTerminal.instances = []
    FakeFitAddon.instances = []
  }

  options: Record<string, unknown>
  cols = 80
  rows = 24
  written: string[] = []
  resetCount = 0
  isDisposed = false
  addons: unknown[] = []
  keyHandler: ((event: KeyboardEvent) => boolean) | undefined
  private dataListeners: Array<Listener<string>> = []
  private resizeListeners: Array<Listener<{ cols: number; rows: number }>> = []

  constructor(options: Record<string, unknown> = {}) {
    this.options = { ...options }
    FakeTerminal.instances.push(this)
  }

  open = vi.fn()
  loadAddon(addon: unknown): void {
    this.addons.push(addon)
  }
  write(data: string): void {
    this.written.push(data)
  }
  reset(): void {
    this.resetCount += 1
    this.written = []
  }
  dispose(): void {
    this.isDisposed = true
  }
  attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean): void {
    this.keyHandler = handler
  }
  onData(listener: Listener<string>) {
    this.dataListeners.push(listener)
    return { dispose: () => (this.dataListeners = this.dataListeners.filter((l) => l !== listener)) }
  }
  onResize(listener: Listener<{ cols: number; rows: number }>) {
    this.resizeListeners.push(listener)
    return { dispose: () => (this.resizeListeners = this.resizeListeners.filter((l) => l !== listener)) }
  }

  // --- テストから操作する ---
  typeData(data: string): void {
    for (const listener of this.dataListeners) listener(data)
  }
  resizeTo(cols: number, rows: number): void {
    this.cols = cols
    this.rows = rows
    for (const listener of this.resizeListeners) listener({ cols, rows })
  }
}

export class FakeFitAddon {
  static instances: FakeFitAddon[] = []
  fit = vi.fn()
  constructor() {
    FakeFitAddon.instances.push(this)
  }
}

export { FakeTerminal as Terminal, FakeFitAddon as FitAddon }

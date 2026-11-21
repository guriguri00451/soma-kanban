import fs from 'node:fs'
import path from 'node:path'
import { PTY_SIZE_MAX, PTY_SIZE_MIN, type AgentPreset, type Session } from '@soma-kanban/shared'
import type { Store } from '../store/index.js'
import { buildClaudeHooksSettings } from './hooks.js'
import { nodePtyFactory, type PtyFactory, type PtyProcess } from './pty.js'
import { RingBuffer, tailByBytes } from './ring-buffer.js'

const DEFAULT_RING_BUFFER_BYTES = 256 * 1024
const INITIAL_COLS = 120
const INITIAL_ROWS = 30
const MAX_WRITE_BYTES = 1024 * 1024
const LOG_FLUSH_INTERVAL_MS = 200
const LOG_FLUSH_BYTES = 64 * 1024
const KILL_GRACE_MS = 3000
const COMMAND_NOT_FOUND_EXIT_CODE = 127
const SIGNAL_EXIT_CODE_BASE = 128
const SIGKILL_NUMBER = 9

export interface SessionManagerOptions {
  store: Store
  /** hooks の通知先（例: http://127.0.0.1:4317） */
  serverUrl: string
  /** hooks が Bearer で使う */
  token: string
  /** テストで差し替える。省略時は node-pty */
  ptyFactory?: PtyFactory
  /** 起動前に cwd へ呼ぶ。T-010 が `.soma/` の git 除外登録をここに結線する */
  prepareWorkdir?: (cwd: string) => void
  ringBufferBytes?: number
}

export type SessionEvent = { type: 'data'; data: string } | { type: 'status'; session: Session }

export class SessionNotRunningError extends Error {
  override name = 'SessionNotRunningError'
}
export class SessionStartError extends Error {
  override name = 'SessionStartError'
}

interface LiveSession {
  session: Session
  pty: PtyProcess
  ring: RingBuffer
  listeners: Set<(event: SessionEvent) => void>
  pendingLog: string
  pendingLogBytes: number
  flushTimer?: NodeJS.Timeout
  /** exited になった後に解決する。stop / shutdown が待つ */
  exited: Promise<void>
  markExited: () => void
  isFinished: boolean
}

export class SessionManager {
  private readonly store: Store
  private readonly serverUrl: string
  private readonly token: string
  private readonly ptyFactory: PtyFactory
  private readonly prepareWorkdir?: (cwd: string) => void
  private readonly ringBufferBytes: number
  private readonly live = new Map<string, LiveSession>()
  private readonly statusListeners = new Set<(session: Session) => void>()
  private readonly outputListeners = new Set<(sessionId: string, data: string) => void>()
  private isShutDown = false

  constructor(options: SessionManagerOptions) {
    this.store = options.store
    this.serverUrl = options.serverUrl
    this.token = options.token
    this.ptyFactory = options.ptyFactory ?? nodePtyFactory
    this.prepareWorkdir = options.prepareWorkdir
    this.ringBufferBytes = options.ringBufferBytes ?? DEFAULT_RING_BUFFER_BYTES
  }

  recoverOnStartup(): number {
    return this.store.sessions.markRunningAsOrphaned()
  }

  start(input: { taskId: string; presetId: string }): Session {
    if (this.isShutDown) throw new SessionStartError('session manager is shut down')
    const task = this.store.tasks.get(input.taskId)
    if (!task) throw new SessionStartError(`task not found: ${input.taskId}`)
    const project = this.store.projects.get(task.projectId)
    if (!project) throw new SessionStartError(`project not found: ${task.projectId}`)
    const preset = this.store.presets.get(input.presetId)
    if (!preset) throw new SessionStartError(`preset not found: ${input.presetId}`)
    validatePreset(preset)

    const cwd = task.worktreePath ?? project.path
    if (!isDirectory(cwd)) throw new SessionStartError(`working directory does not exist: ${cwd}`)
    const reviewDir = path.join(cwd, '.soma', 'review')
    try {
      this.prepareWorkdir?.(cwd)
      fs.mkdirSync(reviewDir, { recursive: true })
    } catch (error) {
      throw new SessionStartError(`failed to prepare working directory ${cwd}: ${errorMessage(error)}`)
    }

    const created = this.store.sessions.create(input)
    const env = this.buildEnv(preset, created.id, reviewDir)
    const args = isClaudeCommand(preset.command) ? ['--settings', buildClaudeHooksSettings(), ...preset.args] : [...preset.args]

    let pty: PtyProcess
    try {
      pty = this.ptyFactory(preset.command, args, { cwd, env, cols: INITIAL_COLS, rows: INITIAL_ROWS })
    } catch (error) {
      return this.recordStartFailure(created, preset.command, error)
    }

    let markExited!: () => void
    const exited = new Promise<void>((resolve) => { markExited = resolve })
    const running = this.store.sessions.updateStatus(created.id, 'running', { pid: pty.pid })!
    const entry: LiveSession = {
      session: running, pty, ring: new RingBuffer(this.ringBufferBytes), listeners: new Set(),
      pendingLog: '', pendingLogBytes: 0, exited, markExited, isFinished: false,
    }
    this.live.set(running.id, entry)
    pty.onData((data) => this.handleData(entry, data))
    pty.onExit((exit) => this.handleExit(entry, exit.signal ? SIGNAL_EXIT_CODE_BASE + exit.signal : exit.exitCode))
    this.emitStatus(entry, running)
    return running
  }

  async stop(sessionId: string): Promise<Session> {
    const entry = this.requireLive(sessionId)
    await this.terminate(entry)
    return this.store.sessions.get(sessionId)!
  }

  write(sessionId: string, data: string): void {
    if (typeof data !== 'string') throw new TypeError('data must be a string')
    if (Buffer.byteLength(data) > MAX_WRITE_BYTES) throw new RangeError(`data exceeds ${MAX_WRITE_BYTES} bytes`)
    const entry = this.requireInteractive(sessionId)
    try {
      entry.pty.write(data)
    } catch (error) {
      throw new SessionNotRunningError(`failed to write to session ${sessionId}: ${errorMessage(error)}`)
    }
  }

  resize(sessionId: string, cols: number, rows: number): void {
    for (const [name, value] of [['cols', cols], ['rows', rows]] as const) {
      if (!Number.isInteger(value) || value < PTY_SIZE_MIN || value > PTY_SIZE_MAX) {
        throw new RangeError(`${name} must be an integer between ${PTY_SIZE_MIN} and ${PTY_SIZE_MAX}`)
      }
    }
    const entry = this.requireLive(sessionId)
    try {
      entry.pty.resize(cols, rows)
    } catch (error) {
      throw new SessionNotRunningError(`failed to resize session ${sessionId}: ${errorMessage(error)}`)
    }
  }

  /** replay の取得と購読開始を同じ tick で行う。間に data が割り込まないので欠落も重複も起きない */
  subscribe(sessionId: string, listener: (event: SessionEvent) => void): { replay: string; unsubscribe: () => void } {
    const entry = this.live.get(sessionId)
    if (!entry) {
      if (!this.store.sessions.get(sessionId)) throw new SessionNotRunningError(`session not found: ${sessionId}`)
      // 終了済み: ログは終了時に必ず書き出し済みなので DB から再構築する
      const stored = this.store.logs.list(sessionId).map((log) => log.chunk).join('')
      return { replay: tailByBytes(stored, this.ringBufferBytes), unsubscribe: () => {} }
    }
    entry.listeners.add(listener)
    return { replay: entry.ring.toString(), unsubscribe: () => void entry.listeners.delete(listener) }
  }

  markStatus(sessionId: string, status: 'running' | 'waiting'): Session {
    const entry = this.requireInteractive(sessionId)
    if (entry.session.status === status) return entry.session
    const updated = this.store.sessions.updateStatus(sessionId, status)!
    this.emitStatus(entry, updated)
    return updated
  }

  onStatus(listener: (session: Session) => void): () => void {
    this.statusListeners.add(listener)
    return () => void this.statusListeners.delete(listener)
  }

  onOutput(listener: (sessionId: string, data: string) => void): () => void {
    this.outputListeners.add(listener)
    return () => void this.outputListeners.delete(listener)
  }

  async shutdown(): Promise<void> {
    this.isShutDown = true
    await Promise.all([...this.live.values()].map((entry) => this.terminate(entry)))
  }

  private buildEnv(preset: AgentPreset, sessionId: string, reviewDir: string): Record<string, string> {
    const inherited = Object.fromEntries(
      Object.entries(process.env).filter((pair): pair is [string, string] => pair[1] !== undefined),
    )
    return {
      ...inherited,
      ...preset.env,
      // プリセットに上書きされると hooks が別のセッション・サーバへ通知してしまうため、必ず最後に設定する。
      // トークンを子プロセスの環境に入れるのは、hook（curl）が Bearer 認証に使うため。
      SOMA_KANBAN_SESSION_ID: sessionId,
      SOMA_KANBAN_URL: this.serverUrl,
      SOMA_KANBAN_TOKEN: this.token,
      SOMA_REVIEW_DIR: reviewDir,
      TERM: 'xterm-256color',
    }
  }

  /** 画面から原因が見えるよう、例外にせず exited(127) として返す */
  private recordStartFailure(created: Session, command: string, error: unknown): Session {
    const message = `failed to start "${command}": ${errorMessage(error)}\r\n`
    safeCall(() => this.store.logs.append(created.id, message))
    const exited = this.store.sessions.updateStatus(created.id, 'exited', { exitCode: COMMAND_NOT_FOUND_EXIT_CODE })!
    this.notifyStatusListeners(exited)
    return this.store.sessions.get(created.id)!
  }

  private handleData(entry: LiveSession, data: string): void {
    if (entry.isFinished) return
    entry.ring.append(data)
    this.queueLog(entry, data)
    for (const listener of [...entry.listeners]) safeCall(() => listener({ type: 'data', data }))
    for (const listener of [...this.outputListeners]) safeCall(() => listener(entry.session.id, data))
  }

  private handleExit(entry: LiveSession, exitCode: number): void {
    if (entry.isFinished) return
    entry.isFinished = true
    this.flushLog(entry)
    const exited = this.store.sessions.updateStatus(entry.session.id, 'exited', { exitCode })!
    this.live.delete(entry.session.id)
    this.emitStatus(entry, exited)
    entry.listeners.clear()
    entry.markExited()
  }

  private queueLog(entry: LiveSession, data: string): void {
    entry.pendingLog += data
    entry.pendingLogBytes += Buffer.byteLength(data)
    if (entry.pendingLogBytes >= LOG_FLUSH_BYTES) {
      this.flushLog(entry)
    } else if (!entry.flushTimer) {
      entry.flushTimer = setTimeout(() => this.flushLog(entry), LOG_FLUSH_INTERVAL_MS)
      entry.flushTimer.unref()
    }
  }

  private flushLog(entry: LiveSession): void {
    if (entry.flushTimer) clearTimeout(entry.flushTimer)
    entry.flushTimer = undefined
    if (entry.pendingLog.length === 0) return
    const chunk = entry.pendingLog
    entry.pendingLog = ''
    entry.pendingLogBytes = 0
    // DB の失敗でサーバ全体を落とさない（ログは表示用の副次的な記録）
    safeCall(() => this.store.logs.append(entry.session.id, chunk))
  }

  /** SIGHUP → 猶予 → SIGKILL。複数回呼ばれても同じ終了待ちを共有する */
  private async terminate(entry: LiveSession): Promise<void> {
    if (entry.isFinished) return
    safeCall(() => entry.pty.kill('SIGHUP'))
    if (await this.waitForExit(entry, KILL_GRACE_MS)) return
    safeCall(() => entry.pty.kill('SIGKILL'))
    if (await this.waitForExit(entry, KILL_GRACE_MS)) return
    // SIGKILL でも終了通知が来ない場合でも、呼び出し側を待たせ続けない
    this.handleExit(entry, SIGNAL_EXIT_CODE_BASE + SIGKILL_NUMBER)
  }

  private async waitForExit(entry: LiveSession, timeoutMs: number): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs) })
    try {
      return await Promise.race([entry.exited.then(() => true as const), timeout])
    } finally {
      clearTimeout(timer)
    }
  }

  private requireLive(sessionId: string): LiveSession {
    const entry = this.live.get(sessionId)
    if (!entry) throw new SessionNotRunningError(`session is not running: ${sessionId}`)
    return entry
  }

  private requireInteractive(sessionId: string): LiveSession {
    const entry = this.requireLive(sessionId)
    if (entry.session.status !== 'running' && entry.session.status !== 'waiting') {
      throw new SessionNotRunningError(`session is not running: ${sessionId}`)
    }
    return entry
  }

  private emitStatus(entry: LiveSession, session: Session): void {
    entry.session = session
    for (const listener of [...entry.listeners]) safeCall(() => listener({ type: 'status', session }))
    this.notifyStatusListeners(session)
  }

  private notifyStatusListeners(session: Session): void {
    for (const listener of [...this.statusListeners]) safeCall(() => listener(session))
  }
}

function validatePreset(preset: AgentPreset): void {
  const { command, args, env } = preset
  if (typeof command !== 'string' || command.trim() === '') throw new SessionStartError('preset command is empty')
  if (command.includes('\0')) throw new SessionStartError('preset command contains a NUL character')
  if (args.some((arg) => typeof arg !== 'string' || arg.includes('\0'))) {
    throw new SessionStartError('preset args must be strings without NUL characters')
  }
  for (const [key, value] of Object.entries(env)) {
    if (key === '' || key.includes('=') || key.includes('\0') || typeof value !== 'string' || value.includes('\0')) {
      throw new SessionStartError(`preset env has an invalid entry: ${JSON.stringify(key)}`)
    }
  }
}

const isClaudeCommand = (command: string): boolean => path.basename(command) === 'claude'

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory()
  } catch {
    return false
  }
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** リスナーや DB の例外が PTY の出力処理を巻き込んで止めないようにする */
function safeCall(fn: () => void): void {
  try {
    fn()
  } catch (error) {
    console.error('[sessions] callback failed:', errorMessage(error))
  }
}

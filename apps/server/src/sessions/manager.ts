import fs from 'node:fs'
import path from 'node:path'
import { PTY_SIZE_MAX, PTY_SIZE_MIN, applyModelToArgs, isValidModelName, supportsModelOverride, type AgentPreset, type Session } from '@soma-kanban/shared'
import { DEV_RUN_ID_ENV } from '../dev-auth.js'
import type { Store } from '../store/index.js'
import { buildClaudeHooksSettings } from './hooks.js'
import { buildAgentRules } from './agent-rules.js'
import { nodePtyFactory, reapOrphanedProcessGroup, type PtyFactory, type PtyProcess } from './pty.js'
import { ensureReviewDirSync } from './review-dir.js'
import { RingBuffer } from './ring-buffer.js'
import type { HookTokenIssuer } from './types.js'

// エージェントが自分で server を dev 起動すると、引き継いだ run ID で同じ home の dev-auth/state.json を
// 「同じ run の再起動」と見なし、人間のセッションを復元・上書きしてしまうため渡さない
const ENV_KEYS_NOT_INHERITED = new Set([DEV_RUN_ID_ENV])

const DEFAULT_RING_BUFFER_BYTES = 256 * 1024
const INITIAL_COLS = 120
const INITIAL_ROWS = 30
/** 縮めたサイズを戻すまでの待ち。アプリが縮んだ状態を一度は観測して再描画するための間 */
const REPAINT_RESTORE_DELAY_MS = 80
const MAX_WRITE_BYTES = 1024 * 1024
const LOG_FLUSH_INTERVAL_MS = 200
const LOG_FLUSH_BYTES = 64 * 1024
const DEFAULT_LOG_LIMIT_BYTES = 16 * 1024 * 1024
const LOG_LIMIT_NOTICE = '\r\n[ログが上限(16MB)に達したため、以降は保存されません]\r\n'
const KILL_GRACE_MS = 3000
const COMMAND_NOT_FOUND_EXIT_CODE = 127
const SIGNAL_EXIT_CODE_BASE = 128
const SIGKILL_NUMBER = 9

export interface SessionManagerOptions {
  store: Store
  /** hooks の通知先（例: http://127.0.0.1:4317） */
  serverUrl: string
  /** セッションごとの hook 専用トークン。マスタートークンはここに渡さない */
  hookTokens: HookTokenIssuer
  /** テストで差し替える。省略時は node-pty */
  ptyFactory?: PtyFactory
  /** 起動前に cwd へ呼ぶ同期フック。`.soma/review` の作成は SessionManager が安全に行う（git 除外登録は非同期のため services 側で行う） */
  prepareWorkdir?: (cwd: string) => void
  ringBufferBytes?: number
  /** DB に保存するログのセッションごとの上限。既定 16MB */
  logLimitBytes?: number
  /** SIGHUP / SIGKILL の後に終了を待つ時間。テストで縮める */
  killGraceMs?: number
}

export type SessionEvent = { type: 'data'; data: string } | { type: 'status'; session: Session }

export class SessionNotRunningError extends Error {
  override name = 'SessionNotRunningError'
}
export class SessionStartError extends Error {
  override name = 'SessionStartError'
}
export class SessionStopError extends Error {
  override name = 'SessionStopError'
}

interface LiveSession {
  session: Session
  pty: PtyProcess
  ring: RingBuffer
  cols: number
  rows: number
  /** requestRepaint が一時的に縮めたサイズを戻すタイマー。resize が来たらその指定を優先して破棄する */
  repaintTimer?: NodeJS.Timeout
  listeners: Set<(event: SessionEvent) => void>
  pendingLog: string
  pendingLogBytes: number
  storedLogBytes: number
  isLogLimitReached: boolean
  flushTimer?: NodeJS.Timeout
  /** exited になった後に解決する。stop / shutdown が待つ */
  exited: Promise<void>
  markExited: () => void
  isFinished: boolean
  /** PTY から終了通知が実際に届いた。isFinished はタイムアウトで打ち切った場合も true になる */
  isExitConfirmed: boolean
}

export class SessionManager {
  private readonly store: Store
  private readonly serverUrl: string
  private readonly hookTokens: HookTokenIssuer
  private readonly ptyFactory: PtyFactory
  private readonly prepareWorkdir?: (cwd: string) => void
  private readonly ringBufferBytes: number
  private readonly logLimitBytes: number
  private readonly killGraceMs: number
  private readonly live = new Map<string, LiveSession>()
  /** 終了を確認できないまま打ち切ったもの。プロセスが残っている可能性がある */
  private readonly unconfirmed = new Set<LiveSession>()
  private readonly startBlockedTaskIds = new Set<string>()
  private readonly statusListeners = new Set<(session: Session) => void>()
  private readonly outputListeners = new Set<(sessionId: string, data: string) => void>()
  private isShutDown = false

  constructor(options: SessionManagerOptions) {
    this.store = options.store
    this.serverUrl = options.serverUrl
    this.hookTokens = options.hookTokens
    this.ptyFactory = options.ptyFactory ?? nodePtyFactory
    this.prepareWorkdir = options.prepareWorkdir
    this.ringBufferBytes = options.ringBufferBytes ?? DEFAULT_RING_BUFFER_BYTES
    this.logLimitBytes = options.logLimitBytes ?? DEFAULT_LOG_LIMIT_BYTES
    this.killGraceMs = options.killGraceMs ?? KILL_GRACE_MS
  }

  recoverOnStartup(): number {
    // orphaned になると二度と終了イベントが来ないので、前回のサーバが発行したトークンはここで失効させる
    for (const session of this.store.sessions.list()) {
      if (session.status === 'starting' || session.status === 'running' || session.status === 'waiting') {
        this.revokeHookToken(session.id)
        // サーバが SIGKILL やクラッシュで落ちると PTY の子が生き残る。DB を orphaned にするだけだとメモリを食い続ける
        if (session.pid !== undefined) safeCall(() => reapOrphanedProcessGroup(session.pid!, session.startedAt))
      }
    }
    return this.store.sessions.markRunningAsOrphaned()
  }

  /** model は枠ごとの指定。claude プリセットにだけ `--model` として反映する（他は書式未確認なので無視） */
  start(input: { taskId: string; presetId: string; model?: string }): Session {
    if (this.isShutDown) throw new SessionStartError('session manager is shut down')
    // 呼び出し元の検証に頼らず、argv に入る直前でも必ず検証する。メッセージに値は含めない
    if (input.model !== undefined && !isValidModelName(input.model)) throw new SessionStartError('model name is invalid')
    // 全ての起動経路（API・自動実行・差し戻し・親子）がここを通るので、削除中の起動はここで止める
    if (this.startBlockedTaskIds.has(input.taskId)) throw new SessionStartError('タスクの削除中はセッションを起動できません')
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
      // `mkdir -p` はエージェントが `.soma` を symlink に差し替えていると外にディレクトリを作る
      ensureReviewDirSync(cwd)
    } catch (error) {
      throw new SessionStartError(`failed to prepare working directory ${cwd}: ${errorMessage(error)}`)
    }

    const created = this.store.sessions.create({ taskId: input.taskId, presetId: input.presetId })
    const isClaude = supportsModelOverride(preset.command)
    const presetArgs = isClaude && input.model !== undefined ? applyModelToArgs(preset.args, input.model) : preset.args
    // 他の CLI は同等の引数を未確認なので、Claude Code だけに渡す
    const agentRules = isClaude ? buildAgentRules(this.store.home, task.role) : undefined
    const rulesArgs = agentRules === undefined ? [] : ['--append-system-prompt', agentRules]
    const args = isClaude ? ['--settings', buildClaudeHooksSettings(), ...rulesArgs, ...presetArgs] : [...presetArgs]

    let pty: PtyProcess
    try {
      const env = this.buildEnv(preset, created.id, reviewDir)
      pty = this.ptyFactory(preset.command, args, { cwd, env, cols: INITIAL_COLS, rows: INITIAL_ROWS })
    } catch (error) {
      return this.recordStartFailure(created, preset.command, error)
    }

    let markExited!: () => void
    const exited = new Promise<void>((resolve) => { markExited = resolve })
    const running = this.store.sessions.updateStatus(created.id, 'running', { pid: pty.pid })!
    const entry: LiveSession = {
      session: running, pty, ring: new RingBuffer(this.ringBufferBytes), cols: INITIAL_COLS, rows: INITIAL_ROWS, listeners: new Set(),
      pendingLog: '', pendingLogBytes: 0, storedLogBytes: 0, isLogLimitReached: false, exited, markExited, isFinished: false,
      isExitConfirmed: false,
    }
    this.live.set(running.id, entry)
    pty.onData((data) => this.handleData(entry, data))
    pty.onExit((exit) => {
      entry.isExitConfirmed = true
      this.unconfirmed.delete(entry)
      this.handleExit(entry, exit.signal ? SIGNAL_EXIT_CODE_BASE + exit.signal : exit.exitCode)
    })
    this.emitStatus(entry, running)
    return running
  }

  async stop(sessionId: string): Promise<Session> {
    const entry = this.requireLive(sessionId)
    await this.terminate(entry)
    return this.store.sessions.get(sessionId)!
  }

  /** 解除関数を返すまで、このタスクの起動を断る。すでに塞がれていれば undefined */
  blockStarts(taskId: string): (() => void) | undefined {
    if (this.startBlockedTaskIds.has(taskId)) return undefined
    this.startBlockedTaskIds.add(taskId)
    return () => void this.startBlockedTaskIds.delete(taskId)
  }

  /**
   * タスクの全セッションを止め、終了を確認できなければ SessionStopError を投げる。
   * stop() と違ってタイムアウトを成功扱いにしない（呼び出し側がこの後で作業フォルダを消すため）
   */
  async stopTaskSessions(taskId: string): Promise<void> {
    const entries = [...this.live.values(), ...this.unconfirmed].filter((entry) => entry.session.taskId === taskId)
    // 1 件が失敗しても、残りの停止が終わるまで待ってから返す
    const results = await Promise.allSettled(entries.map((entry) => this.terminate(entry, { shouldGiveUp: false })))
    const hasFailure = results.some((result) => result.status === 'rejected')
    if (hasFailure || entries.some((entry) => !entry.isExitConfirmed)) {
      throw new SessionStopError(`could not confirm session exit for task ${taskId}`)
    }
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
    clearTimeout(entry.repaintTimer)
    entry.repaintTimer = undefined
    try {
      entry.pty.resize(cols, rows)
      entry.cols = cols
      entry.rows = rows
    } catch (error) {
      throw new SessionNotRunningError(`failed to resize session ${sessionId}: ${errorMessage(error)}`)
    }
  }

  /**
   * TUI に画面を描き直させる。サイズが変わらない resize は SIGWINCH を出さないので、一度だけ 1 列ずらして戻す。
   * replay は切り詰め・サイズ違いで崩れうるため、subscribe 直後に呼んで正しい画面で上書きする
   */
  requestRepaint(sessionId: string): void {
    const entry = this.requireInteractive(sessionId)
    if (entry.repaintTimer) return
    const { cols, rows } = entry
    try {
      entry.pty.resize(cols > PTY_SIZE_MIN ? cols - 1 : cols + 1, rows)
    } catch (error) {
      throw new SessionNotRunningError(`failed to repaint session ${sessionId}: ${errorMessage(error)}`)
    }
    entry.repaintTimer = setTimeout(() => {
      entry.repaintTimer = undefined
      if (entry.isFinished) return
      try {
        entry.pty.resize(cols, rows)
      } catch {
        // 間にプロセスが終了しただけ。handleExit が状態を片付けるので何もしない
      }
    }, REPAINT_RESTORE_DELAY_MS)
    entry.repaintTimer.unref()
  }

  /** replay の取得と購読開始を同じ tick で行う。間に data が割り込まないので欠落も重複も起きない */
  subscribe(sessionId: string, listener: (event: SessionEvent) => void): { replay: string; unsubscribe: () => void } {
    const entry = this.live.get(sessionId)
    if (!entry) {
      if (!this.store.sessions.get(sessionId)) throw new SessionNotRunningError(`session not found: ${sessionId}`)
      // 終了済み: ログは終了時に必ず書き出し済みなので DB から再構築する
      return { replay: this.store.logs.tail(sessionId, this.ringBufferBytes), unsubscribe: () => {} }
    }
    entry.listeners.add(listener)
    return { replay: entry.ring.toReplayString(), unsubscribe: () => void entry.listeners.delete(listener) }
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

  /**
   * 全 PTY を止める（SIGHUP → 3 秒待つ → SIGKILL）。
   * 呼び出し側（T-010）は、この Promise の完了を待ってからプロセスを終了すること。
   * `main.ts` の強制終了の待ち時間（3 秒）より長くかかり得る。
   */
  async shutdown(): Promise<void> {
    this.isShutDown = true
    const results = await Promise.allSettled([...this.live.values()].map((entry) => this.terminate(entry)))
    const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
    if (failure) throw failure.reason
  }

  private buildEnv(preset: AgentPreset, sessionId: string, reviewDir: string): Record<string, string> {
    const inherited = Object.fromEntries(
      Object.entries(process.env).filter(
        (pair): pair is [string, string] => pair[1] !== undefined && !ENV_KEYS_NOT_INHERITED.has(pair[0]),
      ),
    )
    return {
      ...inherited,
      ...preset.env,
      // プリセットに上書きされると hooks が別のセッション・サーバへ通知してしまうため、必ず最後に設定する。
      // トークンを子プロセスの環境に入れるのは、hook（curl）が Bearer 認証に使うため。
      // 渡すのは hook 専用・セッション専用のトークンで、孫プロセスに継承されても被害がそのセッションの通知に限られる。
      SOMA_KANBAN_SESSION_ID: sessionId,
      SOMA_KANBAN_URL: this.serverUrl,
      SOMA_KANBAN_TOKEN: this.hookTokens.issue(sessionId),
      SOMA_REVIEW_DIR: reviewDir,
      TERM: 'xterm-256color',
    }
  }

  /** 画面から原因が見えるよう、例外にせず exited(127) として返す */
  private recordStartFailure(created: Session, command: string, error: unknown): Session {
    const message = `failed to start "${command}": ${errorMessage(error)}\r\n`
    safeCall(() => this.store.logs.append(created.id, message))
    this.revokeHookToken(created.id)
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
    this.revokeHookToken(entry.session.id)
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
    const chunkBytes = entry.pendingLogBytes
    entry.pendingLog = ''
    entry.pendingLogBytes = 0
    if (entry.isLogLimitReached) return
    // 出力し続けるプロセスで DB が際限なく膨らむのを防ぐ。上限を超える塊は丸ごと捨てて、打ち切りを 1 回だけ記録する
    const isOverLimit = entry.storedLogBytes + chunkBytes > this.logLimitBytes
    const toStore = isOverLimit ? LOG_LIMIT_NOTICE : chunk
    entry.isLogLimitReached = isOverLimit
    entry.storedLogBytes += isOverLimit ? 0 : chunkBytes
    // DB の失敗でサーバ全体を落とさない（ログは表示用の副次的な記録）
    safeCall(() => this.store.logs.append(entry.session.id, toStore))
  }

  /**
   * SIGHUP → 猶予 → SIGKILL。シグナルはプロセスグループ全体に届く（pty.ts）。
   * 親が SIGHUP で先に死んでも、SIGHUP を無視する孫が残るので、完了の前に必ずグループへ SIGKILL を送る。
   */
  private async terminate(entry: LiveSession, { shouldGiveUp = true } = {}): Promise<void> {
    if (entry.isFinished) return
    entry.pty.kill('SIGHUP')
    if (await this.waitForExit(entry, this.killGraceMs)) {
      entry.pty.kill('SIGKILL')
      return
    }
    entry.pty.kill('SIGKILL')
    if (await this.waitForExit(entry, this.killGraceMs)) return
    // live に残しておき、後で終了通知が来れば通常どおり片付くようにする
    if (!shouldGiveUp) return
    this.unconfirmed.add(entry)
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

  private revokeHookToken(sessionId: string): void {
    safeCall(() => this.hookTokens.revoke(sessionId))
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

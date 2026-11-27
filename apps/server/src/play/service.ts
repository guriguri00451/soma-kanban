import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import type { PlayState } from '@soma-kanban/shared'
import type { Store } from '../store/index.js'
import { detectPlayCommand, PORT_PLACEHOLDER } from './command.js'
import { startStaticServer, type StaticServer } from './static-server.js'

const DEFAULT_READY_TIMEOUT_MS = 60_000
const DEFAULT_KILL_GRACE_MS = 3_000
const OUTPUT_LIMIT = 64 * 1024
const TCP_POLL_INTERVAL_MS = 300
const GROUP_POLL_INTERVAL_MS = 50
const AFTER_SIGKILL_WAIT_MS = 1_000
// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\x1b\[[0-9;?]*[ -/]*[@-~]/g

export interface PlayServiceOptions {
  store: Store
  readyTimeoutMs?: number
  killGraceMs?: number
  /** テストで本物の npm install を避けるための差し替え口 */
  installCommand?: { file: string; args: readonly string[] }
}

export class PlayStartError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PlayStartError'
  }
}

interface Entry {
  taskId: string
  port: number
  child?: ChildProcess
  staticServer?: StaticServer
  exited: boolean
  /** stop() 由来か、失敗由来か。未設定なら実行中 */
  closeKind?: 'stop' | 'fail'
  terminating?: Promise<void>
  readyPattern?: RegExp
  timers: NodeJS.Timeout[]
}

function needsInstall(dir: string): boolean {
  return fs.existsSync(path.join(dir, 'package.json')) && !fs.existsSync(path.join(dir, 'node_modules'))
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitGroupGone(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (groupAlive(pid)) {
    if (Date.now() >= deadline) return false
    await sleep(GROUP_POLL_INTERVAL_MS)
  }
  return true
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal)
  } catch {
    // 既に終了している
  }
}

function allocatePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        server.close()
        reject(new Error('空きポートを取得できませんでした'))
        return
      }
      server.close(() => resolve(address.port))
    })
  })
}

function canConnect(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' })
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => { socket.destroy(); resolve(false) })
  })
}

/** SOMA_* はトークン等を含み得るため、Play のプロセスには渡さない */
function buildChildEnv(port: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('SOMA_')) env[key] = value
  }
  return { ...env, PORT: String(port), HOST: '127.0.0.1', BROWSER: 'none' }
}

function compileReadyPattern(source: string | undefined): RegExp | undefined {
  if (!source) return undefined
  try {
    return new RegExp(source)
  } catch {
    // 不正な正規表現は無視して TCP 判定だけで進める
    return undefined
  }
}

export class PlayService {
  private readonly store: Store
  private readonly readyTimeoutMs: number
  private readonly installCommand: { file: string; args: readonly string[] }
  private readonly killGraceMs: number
  private readonly entries = new Map<string, Entry>()
  private readonly states = new Map<string, PlayState>()
  private readonly outputs = new Map<string, string>()
  private readonly listeners = new Set<(state: PlayState) => void>()
  /** タスクごとに start / stop を直列化する（再起動で古いプロセスを完全に止めてから起動するため） */
  private readonly queues = new Map<string, Promise<unknown>>()
  private isShuttingDown = false

  constructor(options: PlayServiceOptions) {
    this.store = options.store
    this.readyTimeoutMs = options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS
    this.installCommand = options.installCommand ?? { file: 'npm', args: ['install'] }
    this.killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS
  }

  start(taskId: string): Promise<PlayState> {
    return this.enqueue(taskId, () => this.doStart(taskId))
  }

  stop(taskId: string): Promise<PlayState> {
    return this.enqueue(taskId, async () => {
      await this.closeEntry(taskId)
      return this.publish({ taskId, status: 'stopped' })
    })
  }

  get(taskId: string): PlayState {
    return this.states.get(taskId) ?? { taskId, status: 'stopped' }
  }

  getOutput(taskId: string): string {
    return this.outputs.get(taskId) ?? ''
  }

  onState(listener: (state: PlayState) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  async shutdown(): Promise<void> {
    this.isShuttingDown = true
    await Promise.all([...this.queues.values()].map((queued) => queued.catch(() => undefined)))
    await Promise.all([...this.entries.keys()].map((taskId) => this.stop(taskId)))
  }

  private enqueue<T>(taskId: string, job: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(taskId) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(job)
    this.queues.set(taskId, next)
    return next
  }

  private publish(state: PlayState): PlayState {
    this.states.set(state.taskId, state)
    for (const listener of [...this.listeners]) {
      try {
        listener(state)
      } catch (error) {
        console.error('[play] onState listener failed', error)
      }
    }
    return state
  }

  private appendOutput(taskId: string, chunk: string): void {
    const combined = (this.outputs.get(taskId) ?? '') + chunk
    this.outputs.set(taskId, combined.length > OUTPUT_LIMIT ? combined.slice(-OUTPUT_LIMIT) : combined)
  }

  private async doStart(taskId: string): Promise<PlayState> {
    if (this.isShuttingDown) return this.get(taskId)

    const task = this.store.tasks.get(taskId)
    if (!task) throw new PlayStartError(`タスクが見つかりません: ${taskId}`)
    const project = this.store.projects.get(task.projectId)
    if (!project) throw new PlayStartError(`プロジェクトが見つかりません: ${task.projectId}`)
    const cwd = task.worktreePath ?? project.path
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      throw new PlayStartError(`作業ディレクトリが存在しません: ${cwd}`)
    }
    const config = this.store.playConfigs.get(project.id)
    const detected = detectPlayCommand(cwd, { command: config?.command })
    if (!detected) {
      throw new PlayStartError('実行コマンドを判定できません。プロジェクトの設定で実行コマンドを指定してください')
    }

    await this.closeEntry(taskId)
    if (this.isShuttingDown) return this.get(taskId)

    this.outputs.set(taskId, '')
    const port = await allocatePort()
    const entry: Entry = {
      taskId,
      port,
      exited: false,
      timers: [],
      readyPattern: compileReadyPattern(config?.readyPattern),
    }
    this.entries.set(taskId, entry)
    const starting = this.publish({ taskId, status: 'starting', port, url: `http://127.0.0.1:${port}/` })

    try {
      if (detected.kind === 'static') {
        entry.staticServer = await startStaticServer(detected.root, port)
        this.markReady(entry)
        return starting
      }
      const portText = String(port)
      // 設定コマンドはユーザー自身が書いたもので、ターミナルで打てるものと同じ。
      // パイプや && を使えるようにするため、シェル経由で実行する。
      const [file, args] = detected.kind === 'shell'
        ? ['/bin/sh', ['-c', detected.command.replaceAll(PORT_PLACEHOLDER, portText)]] as const
        : [detected.file, detected.args.map((arg) => arg.replaceAll(PORT_PLACEHOLDER, portText))] as const
      if (needsInstall(cwd)) this.installThenSpawn(entry, file, args, cwd)
      else this.spawnChild(entry, file, args, cwd)
    } catch (error) {
      void this.fail(entry, `起動に失敗しました: ${error instanceof Error ? error.message : String(error)}\n`)
    }
    return starting
  }

  /** 新しい worktree は依存が未インストールなので、dev server の前に入れる。待ち時間は readyTimeoutMs に含めない */
  private installThenSpawn(entry: Entry, file: string, args: readonly string[], cwd: string): void {
    this.appendOutput(entry.taskId, '依存パッケージをインストールします（node_modules が無いため）\n')
    const install = spawn(this.installCommand.file, [...this.installCommand.args], {
      cwd, env: buildChildEnv(entry.port), detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    })
    entry.child = install
    const onData = (chunk: Buffer) => this.appendOutput(entry.taskId, chunk.toString('utf8'))
    install.stdout?.on('data', onData)
    install.stderr?.on('data', onData)
    install.on('error', (error) => {
      entry.exited = true
      void this.fail(entry, `インストールを起動できません: ${error.message}\n`)
    })
    install.on('exit', (code, signal) => {
      // stop() / 失敗で止められた場合は、続きを起動しない
      if (entry.closeKind || this.entries.get(entry.taskId) !== entry) return
      if (code === 0) {
        entry.child = undefined
        try {
          this.spawnChild(entry, file, args, cwd)
        } catch (error) {
          void this.fail(entry, `起動に失敗しました: ${error instanceof Error ? error.message : String(error)}\n`)
        }
        return
      }
      entry.exited = true
      void this.fail(entry, `インストールに失敗しました (code=${code ?? 'null'}, signal=${signal ?? 'null'})\n`)
    })
  }

  private spawnChild(entry: Entry, file: string, args: readonly string[], cwd: string): void {
    // detached でプロセスグループを作る。npm run dev は孫プロセスを作るため、グループごと止める必要がある
    const child = spawn(file, args, { cwd, env: buildChildEnv(entry.port), detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    entry.child = child
    const onData = (chunk: Buffer) => this.handleOutput(entry, chunk.toString('utf8'))
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.on('error', (error) => {
      entry.exited = true
      void this.fail(entry, `プロセスを起動できません: ${error.message}\n`)
    })
    child.on('exit', (code, signal) => {
      entry.exited = true
      void this.fail(entry, `プロセスが終了しました (code=${code ?? 'null'}, signal=${signal ?? 'null'})\n`)
    })

    const poll = setInterval(() => {
      void canConnect(entry.port).then((isOpen) => { if (isOpen) this.markReady(entry) })
    }, TCP_POLL_INTERVAL_MS)
    const timeout = setTimeout(() => {
      void this.fail(entry, `${this.readyTimeoutMs}ms 以内に起動を確認できませんでした\n`)
    }, this.readyTimeoutMs)
    entry.timers.push(poll, timeout)
  }

  private handleOutput(entry: Entry, text: string): void {
    this.appendOutput(entry.taskId, text)
    if (this.entries.get(entry.taskId) !== entry || this.get(entry.taskId).status !== 'starting') return
    const plain = (this.outputs.get(entry.taskId) ?? '').replace(ANSI_PATTERN, '')
    const urlPattern = new RegExp(`https?://(?:127\\.0\\.0\\.1|localhost|0\\.0\\.0\\.0|\\[::1\\]):${entry.port}(?![0-9])`)
    if (urlPattern.test(plain) || entry.readyPattern?.test(plain)) this.markReady(entry)
  }

  private markReady(entry: Entry): void {
    if (this.entries.get(entry.taskId) !== entry || entry.closeKind) return
    if (this.get(entry.taskId).status !== 'starting') return
    this.clearTimers(entry)
    this.publish({ taskId: entry.taskId, status: 'ready', port: entry.port, url: `http://127.0.0.1:${entry.port}/` })
  }

  private clearTimers(entry: Entry): void {
    for (const timer of entry.timers) { clearInterval(timer); clearTimeout(timer) }
    entry.timers = []
  }

  /** 子プロセスを完全に止めてから failed を流す（failed を受けた時点でプロセスが残らないように） */
  private async fail(entry: Entry, reason: string): Promise<void> {
    if (entry.closeKind) return
    entry.closeKind = 'fail'
    this.appendOutput(entry.taskId, reason)
    await this.terminate(entry)
    if (this.entries.get(entry.taskId) === entry && entry.closeKind === 'fail') {
      this.entries.delete(entry.taskId)
      this.publish({ taskId: entry.taskId, status: 'failed' })
    }
  }

  private async closeEntry(taskId: string): Promise<void> {
    const entry = this.entries.get(taskId)
    if (!entry) return
    entry.closeKind = 'stop'
    await this.terminate(entry)
    if (this.entries.get(taskId) === entry) this.entries.delete(taskId)
  }

  private terminate(entry: Entry): Promise<void> {
    entry.terminating ??= this.doTerminate(entry)
    return entry.terminating
  }

  private async doTerminate(entry: Entry): Promise<void> {
    this.clearTimers(entry)
    await entry.staticServer?.close()
    const pid = entry.child?.pid
    if (pid === undefined) return
    signalGroup(pid, 'SIGTERM')
    if (await waitGroupGone(pid, this.killGraceMs)) return
    signalGroup(pid, 'SIGKILL')
    await waitGroupGone(pid, AFTER_SIGKILL_WAIT_MS)
  }
}

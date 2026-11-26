import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Media } from '@soma-kanban/shared'
import type { Store } from '../store/index.js'
import {
  extensionMatchesContentType, hashFile, MediaRejectedError, MediaTooLargeError, mediaTypeOf, sniffMediaType,
  type MediaStorage,
} from './media-storage.js'
import { ensureSafeDirectory, UnsafePathError } from './safe-dir.js'
import { openWithin, OutsideRootError } from './safe-open.js'

const DEFAULT_STABLE_MS = 500
const DEFAULT_MAX_BYTES = 200 * 1024 * 1024
const DEFAULT_MAX_COUNT_PER_TASK = 200
const DEFAULT_MAX_TOTAL_BYTES_PER_TASK = 2 * 1024 * 1024 * 1024
const CHUNK_BYTES = 64 * 1024
const DEFAULT_RESCAN_INTERVAL_MS = 5_000

export interface ReviewWatcherOptions {
  store: Store
  storage: MediaStorage
  stableMs?: number
  maxBytes?: number
  /** タスクごとの件数・合計サイズの上限（テストで小さくするため） */
  maxCountPerTask?: number
  maxTotalBytesPerTask?: number
  /** テスト用。省略時は本物の setTimeout / clearTimeout */
  timers?: { set: typeof setTimeout; clear: typeof clearTimeout }
  /** テスト用。省略時は fs.watch。差し替えると、走査は rescan() を明示的に呼んだときだけ起きる */
  watchFs?: typeof fs.watch
  /**
   * 取りこぼし対策の定期走査の間隔（ms、0 で無効）。macOS の fs.watch は、監視開始の直後や高負荷時にイベントを
   * 落とすことがあるため。本物の setInterval を使うので、timers を差し替えたテストでは 0 にする
   */
  rescanIntervalMs?: number
}

interface Snapshot { size: number; mtimeMs: number }

/** タスクの取り込み済みメディアの台帳。重複判定（内容のハッシュ）と容量の上限に使う */
interface Ledger {
  hashes: Set<string>
  count: number
  bytes: number
  hasWarnedLimit: boolean
}

interface WatchState {
  taskId: string
  sessionId: string | undefined
  /** `<workdir>/.soma/review` の realpath。ここ以外からは取り込まない */
  reviewDir: string
  ledger: Ledger
  active: boolean
  fsWatcher: fs.FSWatcher | undefined
  timers: Map<string, NodeJS.Timeout>
  snapshots: Map<string, Snapshot>
  /** 処理済み（取り込み・拒否・重複のいずれか）の状態。同じ状態のまま定期走査で何度もコピーしないため */
  handled: Map<string, Snapshot>
  rescanTimer: NodeJS.Timeout | undefined
  /** 定期走査が実行中か。遅いディスクで前の走査が終わる前に次が重ならないようにする */
  isRescanning: boolean
}

class DuplicateMediaError extends Error {}
class RejectedContentError extends Error {}
class QuotaExceededError extends Error {}

/** ファイル名・内容はエージェント由来の外部入力なので、ログには種類だけ出す */
function warn(kind: string): void {
  console.warn(`[review] ${kind}`)
}

const errorCode = (error: unknown): string =>
  (error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.name : 'unknown')

/** サイズ分だけ読む。確認済みの fd から読むので、パスの差し替えの影響を受けない */
async function* readChunks(handle: fsp.FileHandle, size: number): AsyncGenerator<Buffer> {
  let position = 0
  while (position < size) {
    const buffer = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, size - position))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
    if (bytesRead === 0) return
    position += bytesRead
    yield buffer.subarray(0, bytesRead)
  }
}

export class ReviewWatcher {
  private readonly store: Store
  private readonly storage: MediaStorage
  private readonly stableMs: number
  private readonly maxBytes: number
  private readonly maxCount: number
  private readonly maxTotalBytes: number
  private readonly timers: { set: typeof setTimeout; clear: typeof clearTimeout }
  private readonly watchFs: typeof fs.watch
  private readonly rescanIntervalMs: number
  private readonly states = new Map<string, WatchState>()
  /** watch / unwatch のたびに進める世代。await をまたいだ古い watch が状態を作らないようにする */
  private readonly generations = new Map<string, number>()
  private readonly listeners = new Set<(media: Media) => void>()
  private readonly inFlight = new Set<Promise<unknown>>()
  /** 取り込みは 1 つずつ。重複判定と容量の確認を、並行する取り込みがすり抜けないようにするため */
  private importQueue: Promise<unknown> = Promise.resolve()
  private isDisposed = false

  constructor(options: ReviewWatcherOptions) {
    this.store = options.store
    this.storage = options.storage
    this.stableMs = options.stableMs ?? DEFAULT_STABLE_MS
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
    this.maxCount = options.maxCountPerTask ?? DEFAULT_MAX_COUNT_PER_TASK
    this.maxTotalBytes = options.maxTotalBytesPerTask ?? DEFAULT_MAX_TOTAL_BYTES_PER_TASK
    this.timers = options.timers ?? { set: setTimeout, clear: clearTimeout }
    this.watchFs = options.watchFs ?? fs.watch
    this.rescanIntervalMs = options.rescanIntervalMs ?? DEFAULT_RESCAN_INTERVAL_MS
  }

  /** `workdir` は `task.worktreePath ?? project.path`。監視するのは `<workdir>/.soma/review` */
  watch(taskId: string, sessionId: string | undefined, workdir: string): void {
    if (this.isDisposed) return
    this.unwatch(taskId)
    const generation = (this.generations.get(taskId) ?? 0)
    this.track(this.start(taskId, sessionId, workdir, generation))
  }

  unwatch(taskId: string): void {
    this.generations.set(taskId, (this.generations.get(taskId) ?? 0) + 1)
    const state = this.states.get(taskId)
    if (!state) return
    this.deactivate(state)
    this.states.delete(taskId)
  }

  onMedia(listener: (media: Media) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * 監視ディレクトリを今すぐ走査して、変化の検知（タイマーの設定）まで行う。
   * fs.watch のイベントは遅れて届くことがあり、テストでは待てないため、その代わりに呼べる入口。
   */
  async rescan(taskId: string): Promise<void> {
    const state = this.states.get(taskId)
    if (!state) return
    const job = (async () => {
      const names = await fsp.readdir(state.reviewDir)
      // 消えたファイルの処理済み記録を残すと、同じ名前・同じサイズ・同じ時刻で置き直されたときに取り込まれず、Map も増え続ける
      const present = new Set(names)
      for (const handledName of state.handled.keys()) if (!present.has(handledName)) state.handled.delete(handledName)
      for (const name of names) await this.observe(state, name)
    })()
    this.track(job)
    await job.catch(() => undefined)
  }

  /**
   * 保留中の走査・stat・コピーがすべて終わったら解決する。
   * 安定待ちのタイマーは含まない（発火は呼び出し側がタイマーを進めて行う。待つと進められずに止まるため）。
   */
  async whenIdle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.allSettled([...this.inFlight])
  }

  dispose(): void {
    this.isDisposed = true
    for (const state of this.states.values()) this.deactivate(state)
    this.states.clear()
    this.generations.clear()
    this.listeners.clear()
  }

  private deactivate(state: WatchState): void {
    state.active = false
    clearInterval(state.rescanTimer)
    state.fsWatcher?.close()
    for (const timer of state.timers.values()) this.timers.clear(timer)
    state.timers.clear()
    state.snapshots.clear()
  }

  private track<T>(promise: Promise<T>): void {
    const tracked = promise.catch(() => { warn('task-failed') }).finally(() => { this.inFlight.delete(tracked) })
    this.inFlight.add(tracked)
  }

  private isCurrent(taskId: string, generation: number): boolean {
    return !this.isDisposed && this.generations.get(taskId) === generation
  }

  private async start(taskId: string, sessionId: string | undefined, workdir: string, generation: number): Promise<void> {
    let reviewDir: string
    let ledger: Ledger
    try {
      reviewDir = (await ensureSafeDirectory(workdir, ['.soma', 'review'])).realDir
      if (!this.isCurrent(taskId, generation)) return
      ledger = await this.buildLedger(taskId)
    } catch (error) {
      warn(error instanceof UnsafePathError ? `unsafe-review-dir:${error.reason}` : `watch-setup-failed:${errorCode(error)}`)
      return
    }
    // 上の await の間に unwatch / 再 watch / dispose された場合は何も作らない
    if (!this.isCurrent(taskId, generation)) return

    const state: WatchState = {
      taskId, sessionId, reviewDir, ledger, active: true, fsWatcher: undefined,
      timers: new Map(), snapshots: new Map(), handled: new Map(), rescanTimer: undefined, isRescanning: false,
    }
    this.states.set(taskId, state)
    try {
      // 先に監視を張ってから走査する。走査中に置かれたファイルを取りこぼさないため
      state.fsWatcher = this.watchFs(reviewDir, { persistent: false }, (_event, filename) => {
        if (filename) this.track(this.observe(state, filename.toString()))
      })
      state.fsWatcher.on('error', (error: NodeJS.ErrnoException) => {
        warn(`watch-error:${errorCode(error)}`)
        state.fsWatcher?.close()
      })
    } catch (error) {
      warn(`watch-failed:${errorCode(error)}`)
    }

    try {
      for (const name of await fsp.readdir(reviewDir)) await this.observe(state, name)
    } catch (error) {
      warn(`scan-failed:${errorCode(error)}`)
    }
    if (this.rescanIntervalMs > 0 && state.active) {
      state.rescanTimer = setInterval(() => {
        if (state.isRescanning) return
        state.isRescanning = true
        void this.rescan(taskId).finally(() => { state.isRescanning = false })
      }, this.rescanIntervalMs)
      state.rescanTimer.unref()
    }
  }

  /** 既存メディアのハッシュと容量を数える。サーバ再起動後に同じファイルを二重に取り込まないため */
  private async buildLedger(taskId: string): Promise<Ledger> {
    const ledger: Ledger = { hashes: new Set(), count: 0, bytes: 0, hasWarnedLimit: false }
    for (const media of this.store.media.list({ taskId })) {
      ledger.count++
      try {
        ledger.bytes += (await fsp.stat(media.path)).size
        ledger.hashes.add(await hashFile(media.path))
      } catch {
        // 消えている・読めないメディアは重複判定の対象にできないだけ
      }
    }
    return ledger
  }

  /** 変化を検知したら現在のサイズを記録し、stableMs 変化が無ければ取り込む */
  private async observe(state: WatchState, name: string): Promise<void> {
    if (!state.active || name !== path.basename(name) || !mediaTypeOf(path.extname(name))) return
    let snapshot: Snapshot
    try {
      const stat = await fsp.lstat(path.join(state.reviewDir, name))
      if (!stat.isFile()) return
      snapshot = { size: stat.size, mtimeMs: stat.mtimeMs }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') warn(`stat-failed:${errorCode(error)}`)
      return
    }
    if (!state.active) return
    const handled = state.handled.get(name)
    if (handled && handled.size === snapshot.size && handled.mtimeMs === snapshot.mtimeMs) return
    const waiting = state.snapshots.get(name)
    // 同じ状態でタイマーが既に待っているなら張り直さない（定期走査で安定待ちが延び続けないように）
    if (waiting && state.timers.has(name) && waiting.size === snapshot.size && waiting.mtimeMs === snapshot.mtimeMs) return
    this.arm(state, name, snapshot)
  }

  private arm(state: WatchState, name: string, snapshot: Snapshot): void {
    this.timers.clear(state.timers.get(name))
    state.snapshots.set(name, snapshot)
    state.timers.set(name, this.timers.set(() => {
      state.timers.delete(name)
      this.track(this.settle(state, name))
    }, this.stableMs))
  }

  private async settle(state: WatchState, name: string): Promise<void> {
    if (!state.active) return
    const before = state.snapshots.get(name)
    if (!before) return
    let current: Snapshot
    try {
      const stat = await fsp.lstat(path.join(state.reviewDir, name))
      current = { size: stat.size, mtimeMs: stat.mtimeMs }
    } catch {
      state.snapshots.delete(name)
      return
    }
    if (!state.active || state.timers.has(name)) return // 待っている間に新しい変化があった
    if (before.size !== current.size || before.mtimeMs !== current.mtimeMs) {
      this.arm(state, name, current) // まだ書き込み中
      return
    }
    state.snapshots.delete(name)
    state.handled.set(name, current)
    const job = this.importQueue.catch(() => undefined).then(() => this.importFile(state, name))
    this.importQueue = job
    try {
      await job
    } catch (error) {
      warn(`import-failed:${errorCode(error)}`)
    }
  }

  private async importFile(state: WatchState, name: string): Promise<void> {
    if (!state.active) return
    const extension = path.extname(name)
    if (!mediaTypeOf(extension)) return
    const filePath = path.join(state.reviewDir, name)

    const linkStat = await fsp.lstat(filePath)
    if (linkStat.isSymbolicLink()) { warn('symlink-rejected'); return }
    if (!linkStat.isFile()) return
    if (linkStat.size > this.maxBytes) { warn('too-large'); return }
    if (this.isOverQuota(state, linkStat.size)) return

    // reviewDir は realpath 済み。パスを再解決させず、絶対パスのまま O_NOFOLLOW_ANY（無い環境は fd の実パス確認）で開く。
    // lstat → realpath → open と段階的に確認すると、各段の間に .soma を差し替えられて外のファイルを開かれる。
    // O_NONBLOCK は FIFO に塞がれないため。開いたあとの fstat で lstat と同じ実体かも再確認する
    let handle: fsp.FileHandle
    try {
      handle = await openWithin(filePath, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK, state.reviewDir)
    } catch (error) {
      if (error instanceof OutsideRootError || (error as NodeJS.ErrnoException).code === 'ELOOP') { warn('outside-review-dir'); return }
      throw error
    }
    try {
      const opened = await handle.stat()
      if (!opened.isFile() || opened.dev !== linkStat.dev || opened.ino !== linkStat.ino) { warn('file-swapped'); return }
      // ハードリンクは lstat では通常ファイルに見え、外のファイル（鍵など）の中身を読めてしまう
      if (opened.nlink !== 1) { warn('hardlink-rejected'); return }
      if (opened.size > this.maxBytes) { warn('too-large'); return }

      const media = await this.saveVerified(state, name, handle, opened)
      if (media) this.emit(media)
    } catch (error) {
      if (error instanceof DuplicateMediaError) return
      if (error instanceof RejectedContentError) { warn('content-mismatch'); return }
      if (error instanceof QuotaExceededError) return
      if (error instanceof MediaTooLargeError) { warn('too-large'); return }
      throw error
    } finally {
      await handle.close()
    }
  }

  private async saveVerified(state: WatchState, name: string, handle: fsp.FileHandle, opened: fs.Stats): Promise<Media | undefined> {
    const extension = path.extname(name)
    let sha256 = ''
    try {
      const media = await this.storage.save({
        taskId: state.taskId,
        ...(state.sessionId !== undefined && { sessionId: state.sessionId }),
        source: 'agent',
        extension,
        content: readChunks(handle, opened.size),
        maxBytes: this.maxBytes,
        verify: async (info) => {
          // 拡張子と中身が合わないものは、画像・動画として配信させない
          const sniffed = sniffMediaType(info.header)
          if (!sniffed || !extensionMatchesContentType(extension, sniffed.contentType)) throw new RejectedContentError()
          if (state.ledger.hashes.has(info.sha256)) throw new DuplicateMediaError()
          sha256 = info.sha256
          const after = await handle.stat()
          return after.size === opened.size && after.mtimeMs === opened.mtimeMs && state.active && !this.isDisposed
        },
      })
      state.ledger.hashes.add(sha256)
      state.ledger.count++
      state.ledger.bytes += opened.size
      return media
    } catch (error) {
      if (error instanceof MediaRejectedError) {
        // コピー中に書き換えられた。まだ監視中なら、安定してから取り込み直す
        if (state.active) await this.observe(state, name)
        return undefined
      }
      throw error
    }
  }

  private isOverQuota(state: WatchState, incomingBytes: number): boolean {
    const { ledger } = state
    if (ledger.count < this.maxCount && ledger.bytes + incomingBytes <= this.maxTotalBytes) return false
    if (!ledger.hasWarnedLimit) {
      ledger.hasWarnedLimit = true
      warn('task-media-limit-reached')
    }
    return true
  }

  private emit(media: Media): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(media)
      } catch {
        warn('listener-failed')
      }
    }
  }
}

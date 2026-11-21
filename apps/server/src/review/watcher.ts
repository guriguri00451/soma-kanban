import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Media } from '@soma-kanban/shared'
import type { Store } from '../store/index.js'
import { MediaRejectedError, MediaTooLargeError, mediaTypeOf, type MediaStorage } from './media-storage.js'

const DEFAULT_STABLE_MS = 500
const DEFAULT_MAX_BYTES = 200 * 1024 * 1024

export interface ReviewWatcherOptions {
  store: Store
  storage: MediaStorage
  stableMs?: number
  maxBytes?: number
}

interface Snapshot { size: number; mtimeMs: number }

interface WatchState {
  taskId: string
  sessionId: string | undefined
  reviewDir: string
  /** watch 時点の realpath。以降に reviewDir がすり替えられても、ここ以外からは取り込まない */
  realDir: string
  active: boolean
  fsWatcher: fs.FSWatcher | undefined
  timers: Map<string, NodeJS.Timeout>
  snapshots: Map<string, Snapshot>
}

/**
 * ファイル名・内容はエージェント由来の外部入力なので、ログには種類だけ出す。
 */
function warn(kind: string): void {
  console.warn(`[review] ${kind}`)
}

const CHUNK_BYTES = 64 * 1024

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

function isSameSnapshot(a: Snapshot, b: Snapshot): boolean {
  return a.size === b.size && a.mtimeMs === b.mtimeMs
}

export class ReviewWatcher {
  private readonly store: Store
  private readonly storage: MediaStorage
  private readonly stableMs: number
  private readonly maxBytes: number
  private readonly states = new Map<string, WatchState>()
  private readonly listeners = new Set<(media: Media) => void>()
  /** 取り込み済みの「パス＋サイズ＋更新時刻」。unwatch → watch でも二重に取り込まないよう、タスクをまたいで保持する */
  private readonly imported = new Map<string, Set<string>>()
  private readonly inFlight = new Set<Promise<unknown>>()
  private isDisposed = false

  constructor(options: ReviewWatcherOptions) {
    this.store = options.store
    this.storage = options.storage
    this.stableMs = options.stableMs ?? DEFAULT_STABLE_MS
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  }

  watch(taskId: string, sessionId: string | undefined, reviewDir: string): void {
    if (this.isDisposed) return
    this.unwatch(taskId)
    this.track(this.start(taskId, sessionId, reviewDir))
  }

  unwatch(taskId: string): void {
    const state = this.states.get(taskId)
    if (!state) return
    this.deactivate(state)
    this.states.delete(taskId)
  }

  onMedia(listener: (media: Media) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** 進行中の stat / 取り込み処理がすべて終わるまで待つ（テスト・終了処理用。タイマーの待ちは含まない） */
  async whenIdle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.allSettled([...this.inFlight])
  }

  dispose(): void {
    this.isDisposed = true
    for (const state of this.states.values()) this.deactivate(state)
    this.states.clear()
    this.listeners.clear()
    this.imported.clear()
  }

  private deactivate(state: WatchState): void {
    state.active = false
    state.fsWatcher?.close()
    for (const timer of state.timers.values()) clearTimeout(timer)
    state.timers.clear()
    state.snapshots.clear()
  }

  private track<T>(promise: Promise<T>): void {
    const tracked = promise.catch(() => { warn('task-failed') }).finally(() => { this.inFlight.delete(tracked) })
    this.inFlight.add(tracked)
  }

  private async start(taskId: string, sessionId: string | undefined, reviewDir: string): Promise<void> {
    let realDir: string
    try {
      await fsp.mkdir(reviewDir, { recursive: true, mode: 0o700 })
      // 監視対象自体がシンボリックリンクなら、別の場所を見に行ってしまうので拒否する
      if ((await fsp.lstat(reviewDir)).isSymbolicLink()) { warn('review-dir-is-symlink'); return }
      realDir = await fsp.realpath(reviewDir)
    } catch (error) {
      warn(`watch-setup-failed:${(error as NodeJS.ErrnoException).code ?? 'unknown'}`)
      return
    }
    // await の間に unwatch / 再 watch / dispose された場合は何もしない
    if (this.isDisposed || this.states.has(taskId)) return

    const state: WatchState = {
      taskId, sessionId, reviewDir, realDir, active: true, fsWatcher: undefined,
      timers: new Map(), snapshots: new Map(),
    }
    this.states.set(taskId, state)
    try {
      // 先に監視を張ってから走査する。走査中に置かれたファイルを取りこぼさないため
      state.fsWatcher = fs.watch(reviewDir, { persistent: false }, (_event, filename) => {
        if (filename) this.track(this.observe(state, filename.toString()))
      })
      state.fsWatcher.on('error', (error: NodeJS.ErrnoException) => {
        warn(`watch-error:${error.code ?? 'unknown'}`)
        state.fsWatcher?.close()
      })
    } catch (error) {
      warn(`watch-failed:${(error as NodeJS.ErrnoException).code ?? 'unknown'}`)
    }

    try {
      for (const name of await fsp.readdir(reviewDir)) await this.observe(state, name)
    } catch (error) {
      warn(`scan-failed:${(error as NodeJS.ErrnoException).code ?? 'unknown'}`)
    }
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
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') warn(`stat-failed:${(error as NodeJS.ErrnoException).code ?? 'unknown'}`)
      return
    }
    if (!state.active) return
    this.arm(state, name, snapshot)
  }

  private arm(state: WatchState, name: string, snapshot: Snapshot): void {
    clearTimeout(state.timers.get(name))
    state.snapshots.set(name, snapshot)
    state.timers.set(name, setTimeout(() => {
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
    if (!isSameSnapshot(before, current)) {
      this.arm(state, name, current) // まだ書き込み中
      return
    }
    state.snapshots.delete(name)
    try {
      await this.importFile(state, name)
    } catch (error) {
      warn(`import-failed:${(error as NodeJS.ErrnoException).code ?? (error as Error).name}`)
    }
  }

  private async importFile(state: WatchState, name: string): Promise<void> {
    const type = mediaTypeOf(path.extname(name))
    if (!type) return
    const filePath = path.join(state.reviewDir, name)

    const linkStat = await fsp.lstat(filePath)
    if (linkStat.isSymbolicLink()) { warn('symlink-rejected'); return }
    if (!linkStat.isFile()) return
    if (linkStat.size > this.maxBytes) { warn('too-large'); return }

    // reviewDir 自体が別の場所にすり替えられていないか、ファイルがその配下にあるかを確認する
    const realFile = await fsp.realpath(filePath)
    if (await fsp.realpath(state.reviewDir) !== state.realDir || path.dirname(realFile) !== state.realDir) {
      warn('outside-review-dir'); return
    }

    // lstat と open の間にすり替えられても、開いたあとの fstat で同じ実体か再確認する。
    // O_NOFOLLOW で最終要素がシンボリックリンクなら open 自体を失敗させ、O_NONBLOCK で FIFO に塞がれないようにする
    const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
    const handle = await fsp.open(filePath, flags)
    try {
      const opened = await handle.stat()
      if (!opened.isFile() || opened.dev !== linkStat.dev || opened.ino !== linkStat.ino) { warn('file-swapped'); return }
      if (opened.size > this.maxBytes) { warn('too-large'); return }

      const key = `${realFile}|${opened.size}|${opened.mtimeMs}`
      const seen = this.imported.get(state.taskId) ?? new Set<string>()
      this.imported.set(state.taskId, seen)
      if (seen.has(key)) return

      let media: Media
      try {
        media = await this.storage.save({
          taskId: state.taskId,
          ...(state.sessionId !== undefined && { sessionId: state.sessionId }),
          source: 'agent',
          extension: path.extname(name),
          content: readChunks(handle, opened.size),
          maxBytes: this.maxBytes,
          verify: async () => {
            const after = await handle.stat()
            return after.size === opened.size && after.mtimeMs === opened.mtimeMs && state.active && !this.isDisposed
          },
        })
      } catch (error) {
        if (error instanceof MediaRejectedError) {
          // コピー中に書き換えられた。まだ監視中なら、安定してから取り込み直す
          if (state.active) await this.observe(state, name)
          return
        }
        if (error instanceof MediaTooLargeError) { warn('too-large'); return }
        throw error
      }
      seen.add(key)
      this.emit(media)
    } finally {
      await handle.close()
    }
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

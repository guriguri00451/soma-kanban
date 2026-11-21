import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Browser, BrowserContext, Page } from 'playwright-core'
import type { Media, PlayState } from '@soma-kanban/shared'
import type { PlayService } from '../play/index.js'
import type { Store } from '../store/index.js'
import type { MediaStorage } from './media-storage.js'

const DEFAULT_VIDEO_MS = 5_000
const READY_TIMEOUT_MS = 60_000
const PAGE_LOAD_TIMEOUT_MS = 30_000
const VIEWPORT = { width: 1280, height: 720 }
const INSTALL_HINT = '撮影をスキップしました。`npx playwright-core install chromium` を実行してください'

export type ChromiumLauncher = () => Promise<Browser>

export interface CaptureServiceOptions {
  store: Store
  play: PlayService
  storage: MediaStorage
  videoMs?: number
  launch?: ChromiumLauncher
}

class CaptureSkipped extends Error {}

async function defaultLauncher(): Promise<Browser> {
  const { chromium } = await import('playwright-core')
  return chromium.launch({
    headless: true,
    // ルーティングで漏れる経路（DNS 先読みなど）への多層防御。127.0.0.1 以外は名前解決させない
    args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'],
  })
}

function isAllowedUrl(rawUrl: string, port: number): boolean {
  try {
    const url = new URL(rawUrl)
    if (url.protocol === 'http:' || url.protocol === 'ws:') {
      return url.hostname === '127.0.0.1' && url.port === String(port)
    }
    // data:/blob:/about: はネットワークに出ない。それ以外（https・file・ftp など）はすべて拒否
    return url.protocol === 'data:' || url.protocol === 'blob:' || url.protocol === 'about:'
  } catch {
    return false
  }
}

export class CaptureService {
  private readonly store: Store
  private readonly play: PlayService
  private readonly storage: MediaStorage
  private readonly videoMs: number
  private readonly launch: ChromiumLauncher | undefined
  private readonly mediaListeners = new Set<(media: Media) => void>()
  private readonly warningListeners = new Set<(message: string) => void>()
  private readonly running = new Map<string, Promise<Media[]>>()
  /** 同時に動くブラウザを 1 つに保つ直列キュー（メモリ節約） */
  private queueTail: Promise<unknown> = Promise.resolve()
  private currentBrowser: Browser | undefined
  private isDisposed = false

  constructor(options: CaptureServiceOptions) {
    this.store = options.store
    this.play = options.play
    this.storage = options.storage
    this.videoMs = options.videoMs ?? DEFAULT_VIDEO_MS
    this.launch = options.launch
  }

  async isAvailable(): Promise<boolean> {
    // 実行ファイルのパスは headless shell と通常版で異なり、存在確認だと取り違える。実際に起動できるかで判定する
    try {
      await (await (this.launch ?? defaultLauncher)()).close()
      return true
    } catch {
      return false
    }
  }

  /** 同じタスクの撮影が実行中なら、新しく始めず同じ結果を返す */
  captureTask(taskId: string, sessionId?: string): Promise<Media[]> {
    const existing = this.running.get(taskId)
    if (existing) return existing
    const job = this.queueTail.catch(() => undefined).then(() => this.runCapture(taskId, sessionId))
    this.queueTail = job
    const tracked = job.finally(() => { this.running.delete(taskId) })
    this.running.set(taskId, tracked)
    return tracked
  }

  onMedia(listener: (media: Media) => void): () => void {
    this.mediaListeners.add(listener)
    return () => { this.mediaListeners.delete(listener) }
  }

  onWarning(listener: (message: string) => void): () => void {
    this.warningListeners.add(listener)
    return () => { this.warningListeners.delete(listener) }
  }

  async dispose(): Promise<void> {
    this.isDisposed = true
    await this.currentBrowser?.close().catch(() => undefined)
    await Promise.allSettled([...this.running.values()])
    this.mediaListeners.clear()
    this.warningListeners.clear()
  }

  private warn(message: string): void {
    for (const listener of [...this.warningListeners]) {
      try { listener(message) } catch { console.warn('[review] warning listener failed') }
    }
  }

  private async runCapture(taskId: string, sessionId: string | undefined): Promise<Media[]> {
    if (this.isDisposed) return []
    let browser: Browser | undefined
    let isStartedByUs = false
    let tmpDir: string | undefined
    try {
      try {
        browser = await (this.launch ?? defaultLauncher)()
      } catch {
        throw new CaptureSkipped(INSTALL_HINT)
      }
      this.currentBrowser = browser

      const before = this.play.get(taskId).status
      isStartedByUs = before !== 'starting' && before !== 'ready'
      const port = await this.ensureReady(taskId, isStartedByUs)

      tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'soma-capture-'))
      return await this.record(browser, taskId, sessionId, port, tmpDir)
    } catch (error) {
      this.warn(error instanceof CaptureSkipped ? error.message : `撮影に失敗しました: ${error instanceof Error ? error.message : String(error)}`)
      return []
    } finally {
      await browser?.close().catch(() => undefined)
      if (this.currentBrowser === browser) this.currentBrowser = undefined
      if (isStartedByUs) await this.play.stop(taskId).catch(() => undefined)
      if (tmpDir) await fsp.rm(tmpDir, { recursive: true, force: true })
    }
  }

  /** ユーザーが▶で起動済みなら再起動せず ready を待つだけにする（start は既存プロセスを止めてしまうため） */
  private ensureReady(taskId: string, shouldStart: boolean): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => finish(new CaptureSkipped(`${READY_TIMEOUT_MS / 1000} 秒以内に Play が起動しませんでした`)), READY_TIMEOUT_MS)
      const unsubscribe = this.play.onState((state) => check(state))
      const finish = (result: number | Error) => {
        clearTimeout(timer)
        unsubscribe()
        if (typeof result === 'number') resolve(result)
        else reject(result)
      }
      const check = (state: PlayState) => {
        if (state.taskId !== taskId) return
        if (state.status === 'ready' && state.port !== undefined) finish(state.port)
        else if (state.status === 'failed') finish(new CaptureSkipped('Play の起動に失敗したため、撮影をスキップしました'))
        else if (state.status === 'stopped' && !shouldStart) finish(new CaptureSkipped('Play が停止したため、撮影をスキップしました'))
      }
      if (shouldStart) {
        this.play.start(taskId).then(check, (error: unknown) => {
          finish(new CaptureSkipped(`Play を起動できません: ${error instanceof Error ? error.message : String(error)}`))
        })
      }
      check(this.play.get(taskId))
    })
  }

  private async record(browser: Browser, taskId: string, sessionId: string | undefined, port: number, tmpDir: string): Promise<Media[]> {
    const context = await browser.newContext({
      viewport: VIEWPORT,
      recordVideo: { dir: tmpDir, size: VIEWPORT },
      acceptDownloads: false,
      serviceWorkers: 'block',
      permissions: [],
    })
    let isContextClosed = false
    try {
      await this.lockDown(context, port)
      const page = await context.newPage()
      this.denyInteractions(page)
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load', timeout: PAGE_LOAD_TIMEOUT_MS })
      const screenshot = await page.screenshot({ type: 'png' })
      // 録画はコンテキスト作成時から始まっている。指定の長さ分だけ動かし続けてから閉じる
      await page.waitForTimeout(this.videoMs)
      const video = page.video()
      await context.close()
      isContextClosed = true
      const videoPath = video ? await video.path() : undefined

      const results: Media[] = []
      results.push(await this.storage.save({ taskId, ...(sessionId !== undefined && { sessionId }), source: 'capture', extension: '.png', content: screenshot }))
      if (videoPath) {
        results.push(await this.storage.save({
          taskId, ...(sessionId !== undefined && { sessionId }), source: 'capture', extension: '.webm',
          content: fs.createReadStream(videoPath),
        }))
      }
      for (const media of results) this.emitMedia(media)
      return results
    } finally {
      if (!isContextClosed) await context.close().catch(() => undefined)
    }
  }

  /** 撮影中のゲームのコードが外部に通信できないよう、許可した 127.0.0.1:<port> 以外は遮断する */
  private async lockDown(context: BrowserContext, port: number): Promise<void> {
    await context.route('**/*', (route) => {
      if (isAllowedUrl(route.request().url(), port)) return route.continue()
      return route.abort('blockedbyclient')
    })
    // WebSocket は route を通らないため別に塞ぐ
    await context.routeWebSocket(/.*/, (ws) => {
      if (isAllowedUrl(ws.url(), port)) ws.connectToServer()
      else void ws.close({ code: 1008, reason: 'blocked' })
    })
    context.on('page', (popup) => {
      // window.open などで増えたタブは閉じる。撮影対象は最初のページだけ
      if (context.pages().length > 1) void popup.close().catch(() => undefined)
    })
  }

  private denyInteractions(page: Page): void {
    page.on('download', (download) => { void download.cancel().catch(() => undefined) })
    // リスナーがあると OS のファイル選択ダイアログは開かない
    page.on('filechooser', () => undefined)
    page.on('dialog', (dialog) => { void dialog.dismiss().catch(() => undefined) })
  }

  private emitMedia(media: Media): void {
    for (const listener of [...this.mediaListeners]) {
      try { listener(media) } catch { console.warn('[review] media listener failed') }
    }
  }
}

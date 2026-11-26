import fs from 'node:fs'
import http from 'node:http'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Browser, BrowserContext, LaunchOptions, Page, Request, Route } from 'playwright-core'
import type { Media, PlayState } from '@soma-kanban/shared'
import type { PlayService } from '../play/index.js'
import type { Store } from '../store/index.js'
import type { MediaStorage } from './media-storage.js'

const DEFAULT_VIDEO_MS = 5_000
const DEFAULT_CAPTURE_TIMEOUT_MS = 120_000
const READY_TIMEOUT_MS = 60_000
const PAGE_LOAD_TIMEOUT_MS = 30_000
const MAX_RESPONSE_BYTES = 50 * 1024 * 1024
const GAME_REQUEST_TIMEOUT_MS = 30_000
const MAX_CONCURRENT_FETCHES = 6
const TOTAL_BODY_BUDGET_BYTES = 128 * 1024 * 1024
/** これを超える本文の route.fulfill は 1 本ずつにする */
const LARGE_BODY_BYTES = 8 * 1024 * 1024
const VIEWPORT = { width: 1280, height: 720 }
/** ページのフレーム外（Worker 内の WebSocket・SharedWorker）は routeWebSocket が効かないため、CSP でも接続先を同一オリジンに絞る */
const CONTAINMENT_CSP = "connect-src 'self'; worker-src 'self' blob:"
const HOP_BY_HOP_HEADERS = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-length', 'content-encoding', 'proxy-connection', 'upgrade'])

// 利用者に見せる文言は固定にする。Playwright のエラー文にはパスや URL が含まれるため、詳細は console.error にだけ出す
const WARNING_NOT_INSTALLED = '撮影をスキップしました。`npx playwright-core install chromium` を実行してください'
const WARNING_NO_SANDBOX = 'ブラウザのサンドボックスが使えないため撮影をスキップしました'
const WARNING_PLAY_FAILED = 'Play の起動に失敗したため、撮影をスキップしました'
const WARNING_READY_TIMEOUT = 'Play の起動を待ちきれなかったため、撮影をスキップしました'
const WARNING_TIMEOUT = '撮影がタイムアウトしました'
const WARNING_FAILED = '撮影に失敗しました'

/**
 * 撮影するのは信頼できないゲームのコードなので、起動オプションで外向き通信の経路を絞る。
 * `chromiumSandbox: true` を明示しないと Playwright は `--no-sandbox` を付ける。
 */
export const CHROMIUM_LAUNCH_OPTIONS: LaunchOptions = {
  headless: true,
  chromiumSandbox: true,
  args: [
    // ルーティングで漏れる経路（DNS 先読みなど）への多層防御。127.0.0.1 以外は名前解決させない
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
    // WebRTC は UDP で直接通信でき、context.route を通らない。ただしこの 2 つは ICE の IP の扱いを変えるだけで、
    // TURN over TCP は止められない。実際の防御は下の DISABLE_UDP_APIS_SCRIPT（API 自体を消す）が唯一
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    // HTTP/3 (QUIC) も UDP
    '--disable-quic',
  ],
}

/**
 * ページの最初のスクリプトより前に、UDP を使える API を使えなくする（addInitScript は全フレームで先に走る）。
 * WebRTC（TURN over TCP を含む）に対する実質的な防御はこのスクリプトだけ。iframe・about:blank・srcdoc・popup でも効く。
 */
const DISABLE_UDP_APIS_SCRIPT = `
for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'WebTransport', 'RTCSessionDescription']) {
  try { Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false }) } catch {}
}
`

export interface CaptureTaskOptions {
  /** false なら Play が止まっているときに起動せず、撮影をスキップする（既定は起動する） */
  shouldStartPlay?: boolean
}

export type ChromiumLauncher = (options: LaunchOptions) => Promise<Browser>

export interface CaptureServiceOptions {
  store: Store
  play: PlayService
  storage: MediaStorage
  videoMs?: number
  /** 撮影全体（Play の ready 待ち＋撮影）の上限 */
  timeoutMs?: number
  launch?: ChromiumLauncher
}

/** 利用者に見せてよい固定文言だけを持つ。詳細（cause）は console.error 用 */
class CaptureSkipped extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message)
  }
}

async function defaultLauncher(options: LaunchOptions): Promise<Browser> {
  const { chromium } = await import('playwright-core')
  return chromium.launch(options)
}

function parseUrl(rawUrl: string): URL | undefined {
  try {
    return new URL(rawUrl)
  } catch {
    return undefined
  }
}

/** 許可するのは撮影するゲームのオリジン（http://127.0.0.1:<port>）だけ */
function isAllowedOrigin(rawUrl: string, port: number): boolean {
  const url = parseUrl(rawUrl)
  return url !== undefined && (url.protocol === 'http:' || url.protocol === 'ws:') && url.hostname === '127.0.0.1' && url.port === String(port)
}

/** ネットワークに出ない URL。route には通常来ないが、来ても通信にはならない */
function isLocalOnlyUrl(rawUrl: string): boolean {
  const protocol = parseUrl(rawUrl)?.protocol
  return protocol === 'data:' || protocol === 'blob:' || protocol === 'about:'
}

interface GameResponse { status: number; headers: Record<string, string>; body: Buffer }

/**
 * ゲームからの取得を同時 MAX_CONCURRENT_FETCHES 本に絞り、取得中の本文の合計も TOTAL_BODY_BUDGET_BYTES までにする。
 * 1 リクエストごとの上限だけだと、ページが無限 chunked を大量に並列 fetch したとき RSS が本数に比例して増える。
 */
export class GameFetchLimiter {
  private active = 0
  private heldBytes = 0
  private readonly waiters: Array<() => void> = []
  private readonly byteWaiters: Array<{ lease: FetchLease; bytes: number; grant: () => void }> = []
  private fulfillTail: Promise<unknown> = Promise.resolve()

  /** 空きができるまで順番待ちする。signal が abort されたら待ちをやめて reject する */
  acquire(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new Error('game request timed out'))
    if (this.active < MAX_CONCURRENT_FETCHES) { this.active++; return Promise.resolve() }
    return new Promise<void>((resolve, reject) => {
      const grant = () => { signal.removeEventListener('abort', onAbort); resolve() }
      const onAbort = () => {
        const index = this.waiters.indexOf(grant)
        if (index >= 0) this.waiters.splice(index, 1)
        reject(new Error('game request timed out'))
      }
      this.waiters.push(grant)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  /** 予算内なら確保して true。超えるなら何も確保せず false */
  tryReserve(lease: FetchLease, bytes: number): boolean {
    if (this.heldBytes + bytes > TOTAL_BODY_BUDGET_BYTES) return false
    this.heldBytes += bytes
    lease.bytes += bytes
    return true
  }

  /**
   * content-length が分かる応答は先に全量を予約し、空くまで順番待ちする（部分的に確保して共倒れになるのを防ぐ）。
   * 予算そのものを超える宣言長は待っても永遠に入らないので false を返す。signal が abort されたら reject する
   */
  reserveDeclared(lease: FetchLease, bytes: number, signal: AbortSignal): Promise<boolean> {
    if (bytes > TOTAL_BODY_BUDGET_BYTES) return Promise.resolve(false)
    if (signal.aborted) return Promise.reject(new Error('game request timed out'))
    if (this.byteWaiters.length === 0 && this.tryReserve(lease, bytes)) return Promise.resolve(true)
    return new Promise<boolean>((resolve, reject) => {
      const entry = {
        lease, bytes,
        grant: () => { signal.removeEventListener('abort', onAbort); resolve(true) },
      }
      const onAbort = () => {
        const index = this.byteWaiters.indexOf(entry)
        if (index >= 0) this.byteWaiters.splice(index, 1)
        reject(new Error('game request timed out'))
      }
      this.byteWaiters.push(entry)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  /**
   * route.fulfill は CDP 越しに本文を約 7 倍にコピーする。大きい本文を並列に fulfill すると予算（128MB）を守っていても
   * RSS が数 GB になるため、大きい本文は 1 本ずつ直列にする（予算に倍率を掛ける方式だと正常な大きいファイルが入らなくなる）
   */
  async fulfillExclusively(bodyBytes: number, fulfill: () => Promise<void>): Promise<void> {
    if (bodyBytes <= LARGE_BODY_BYTES) return fulfill()
    const run = this.fulfillTail.catch(() => undefined).then(fulfill)
    this.fulfillTail = run
    return run
  }

  /** 枠とバイトを返す。fulfill が終わるまで本文はメモリにあるので、呼ぶのはその後 */
  release(lease: FetchLease): void {
    this.heldBytes -= lease.bytes
    lease.bytes = 0
    while (this.byteWaiters.length > 0) {
      const head = this.byteWaiters[0]!
      if (!this.tryReserve(head.lease, head.bytes)) break
      this.byteWaiters.shift()
      head.grant()
    }
    const next = this.waiters.shift()
    if (next) next() // 枠は待っている側へ引き継ぐ（active は減らさない）
    else this.active--
  }
}

export interface FetchLease { bytes: number }

/** 127.0.0.1:<port> へ取得する。本文は 1 本あたり MAX_RESPONSE_BYTES、全体で予算を超えた時点で接続ごと打ち切る */
function fetchFromGame(request: Request, port: number, limiter: GameFetchLimiter, lease: FetchLease, signal: AbortSignal): Promise<GameResponse | 'too-large'> {
  return new Promise((resolve, reject) => {
    const url = new URL(request.url())
    // 圧縮は頼まない（fulfill に渡す本文を展開済みにするため）。Host は接続先に合わせる
    const { 'accept-encoding': _encoding, host: _host, connection: _connection, ...headers } = request.headers()
    const outgoing = http.request({
      host: '127.0.0.1', port, method: request.method(), path: `${url.pathname}${url.search}`,
      headers: { ...headers, host: `127.0.0.1:${port}` }, timeout: GAME_REQUEST_TIMEOUT_MS, signal,
    }, (incoming) => {
      const declaredLength = Number(incoming.headers['content-length'])
      const isDeclared = incoming.headers['content-length'] !== undefined && Number.isFinite(declaredLength) && declaredLength >= 0
      if (isDeclared && declaredLength > MAX_RESPONSE_BYTES) { outgoing.destroy(); resolve('too-large'); return }
      const chunks: Buffer[] = []
      let received = 0
      const startReading = () => {
        incoming.on('data', (chunk: Buffer) => {
          received += chunk.length
          // 長さ不明（chunked）は 1 チャンクずつ確保し、予算を超えたら即 abort。宣言長ありは予約済み
          const isOverBudget = !isDeclared && !limiter.tryReserve(lease, chunk.length)
          if (received > MAX_RESPONSE_BYTES || isOverBudget) {
            chunks.length = 0
            outgoing.destroy()
            resolve('too-large')
            return
          }
          chunks.push(chunk)
        })
        incoming.resume()
      }
      const onEnd = () => {
        resolve({ status: incoming.statusCode ?? 502, headers: toFulfillHeaders(incoming.headers), body: Buffer.concat(chunks) })
      }
      incoming.on('end', onEnd)
      incoming.on('error', reject)
      if (!isDeclared) { startReading(); return }
      // 予約が取れるまで読まない（本文をメモリに積まずに待たせる）
      incoming.pause()
      limiter.reserveDeclared(lease, declaredLength, signal).then((isReserved) => {
        if (isReserved) startReading()
        else { outgoing.destroy(); resolve('too-large') }
      }, (error: unknown) => { outgoing.destroy(); reject(error) })
    })
    // timeout は無通信の上限。全体の上限（待ち時間を含む）は呼び出し側の signal が担う
    outgoing.on('timeout', () => outgoing.destroy(new Error('game request timed out')))
    outgoing.on('error', reject)
    const postData = request.postDataBuffer()
    outgoing.end(postData ?? undefined)
  })
}

function toFulfillHeaders(raw: http.IncomingHttpHeaders): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined || HOP_BY_HOP_HEADERS.has(name)) continue
    headers[name] = Array.isArray(value) ? value.join('\n') : value
  }
  return headers
}

/** ゲーム自身の CSP は残したまま、もう 1 つ足す（複数の CSP はすべてが適用され、緩くはならない） */
function addContainmentCsp(headers: Record<string, string>): Record<string, string> {
  const existing = headers['content-security-policy']
  return { ...headers, 'content-security-policy': existing ? `${existing}, ${CONTAINMENT_CSP}` : CONTAINMENT_CSP }
}

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error)
}

interface JobState {
  browser?: Browser
  tmpDir?: string
  startedPort?: number
  isStartedByUs: boolean
  isCleanedUp: boolean
}

export class CaptureService {
  private readonly play: PlayService
  private readonly storage: MediaStorage
  private readonly videoMs: number
  private readonly timeoutMs: number
  private readonly launch: ChromiumLauncher | undefined
  private readonly mediaListeners = new Set<(media: Media) => void>()
  private readonly warningListeners = new Set<(message: string) => void>()
  private readonly running = new Map<string, Promise<Media[]>>()
  /** 同時に動くブラウザを 1 つに保つ直列キュー（メモリ節約） */
  private queueTail: Promise<unknown> = Promise.resolve()
  private readonly fetchLimiter = new GameFetchLimiter()
  private currentBrowser: Browser | undefined
  private isDisposed = false

  constructor(options: CaptureServiceOptions) {
    this.play = options.play
    this.storage = options.storage
    this.videoMs = options.videoMs ?? DEFAULT_VIDEO_MS
    this.timeoutMs = options.timeoutMs ?? DEFAULT_CAPTURE_TIMEOUT_MS
    this.launch = options.launch
  }

  async isAvailable(): Promise<boolean> {
    // 実行ファイルのパスは headless shell と通常版で異なり、存在確認だと取り違える。実際に起動できるかで判定する
    try {
      await (await (this.launch ?? defaultLauncher)(CHROMIUM_LAUNCH_OPTIONS)).close()
      return true
    } catch {
      return false
    }
  }

  /** 同じタスクの撮影が実行中なら、新しく始めず同じ結果を返す */
  captureTask(taskId: string, sessionId?: string, options: CaptureTaskOptions = {}): Promise<Media[]> {
    const existing = this.running.get(taskId)
    if (existing) return existing
    const job = this.queueTail.catch(() => undefined).then(() => this.runCapture(taskId, sessionId, options))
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

  /** 撮影全体に上限を付ける。超えたらブラウザを閉じ、後続の撮影が詰まらないよう結果を返す */
  private async runCapture(taskId: string, sessionId: string | undefined, options: CaptureTaskOptions): Promise<Media[]> {
    if (this.isDisposed) return []
    const state: JobState = { isStartedByUs: false, isCleanedUp: false }
    let timer: NodeJS.Timeout | undefined
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), this.timeoutMs)
    })
    const work = this.doCapture(taskId, sessionId, state, options)
    try {
      const outcome = await Promise.race([work, timedOut])
      if (outcome !== 'timeout') return outcome
      this.warn(WARNING_TIMEOUT)
      await this.cleanup(taskId, state)
      // 止まったままの work が後から失敗しても未処理の拒否にしない
      work.catch(() => undefined)
      return []
    } finally {
      clearTimeout(timer)
      await this.cleanup(taskId, state)
    }
  }

  private async doCapture(taskId: string, sessionId: string | undefined, state: JobState, options: CaptureTaskOptions): Promise<Media[]> {
    try {
      state.browser = await this.launchBrowser()
      this.currentBrowser = state.browser

      const before = this.play.get(taskId).status
      // ブラウザ起動待ちの間にユーザーが Play を止めた場合、勝手に再起動しない（ライフサイクル経由の撮影）
      if (options.shouldStartPlay === false && before !== 'starting' && before !== 'ready') return []
      state.isStartedByUs = before !== 'starting' && before !== 'ready'
      const port = await this.ensureReady(taskId, state.isStartedByUs)
      // 自分で起動した場合だけ、そのインスタンス（ポート）を覚える。撮影中にユーザーが再起動したら止めない
      if (state.isStartedByUs) state.startedPort = port

      state.tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'soma-capture-'))
      return await this.record(state.browser, taskId, sessionId, port, state.tmpDir)
    } catch (error) {
      if (error instanceof CaptureSkipped) {
        if (error.cause !== undefined) console.error('[review] capture skipped:', describeError(error.cause))
        this.warn(error.message)
      } else {
        console.error('[review] capture failed:', describeError(error))
        this.warn(WARNING_FAILED)
      }
      return []
    }
  }

  private async launchBrowser(): Promise<Browser> {
    try {
      return await (this.launch ?? defaultLauncher)(CHROMIUM_LAUNCH_OPTIONS)
    } catch (error) {
      // サンドボックスが使えない場合に --no-sandbox へフォールバックしてはいけない（信頼できないコードを動かすため）
      const message = error instanceof Error ? error.message : String(error)
      throw new CaptureSkipped(/sandbox/i.test(message) ? WARNING_NO_SANDBOX : WARNING_NOT_INSTALLED, error)
    }
  }

  private async cleanup(taskId: string, state: JobState): Promise<void> {
    if (state.isCleanedUp) return
    state.isCleanedUp = true
    const browser = state.browser
    await browser?.close().catch(() => undefined)
    if (browser && this.currentBrowser === browser) this.currentBrowser = undefined
    if (state.isStartedByUs && state.startedPort !== undefined) {
      const current = this.play.get(taskId)
      if (current.port === state.startedPort && current.status !== 'stopped') await this.play.stop(taskId).catch(() => undefined)
    }
    if (state.tmpDir) await fsp.rm(state.tmpDir, { recursive: true, force: true })
  }

  /** ユーザーが▶で起動済みなら再起動せず ready を待つだけにする（start は既存プロセスを止めてしまうため） */
  private ensureReady(taskId: string, shouldStart: boolean): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => finish(new CaptureSkipped(WARNING_READY_TIMEOUT)), READY_TIMEOUT_MS)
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
        else if (state.status === 'failed') finish(new CaptureSkipped(WARNING_PLAY_FAILED))
        else if (state.status === 'stopped' && !shouldStart) finish(new CaptureSkipped(WARNING_PLAY_FAILED))
      }
      if (shouldStart) {
        this.play.start(taskId).then(check, (error: unknown) => { finish(new CaptureSkipped(WARNING_PLAY_FAILED, error)) })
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

      const owner = sessionId !== undefined ? { sessionId } : {}
      const results: Media[] = []
      results.push(await this.storage.save({ taskId, ...owner, source: 'capture', extension: '.png', content: screenshot }))
      if (videoPath) {
        results.push(await this.storage.save({
          taskId, ...owner, source: 'capture', extension: '.webm', content: fs.createReadStream(videoPath),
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
    await context.addInitScript(DISABLE_UDP_APIS_SCRIPT)
    await context.route('**/*', (route) => this.handleRoute(route, port))
    // WebSocket は route を通らないため別に塞ぐ
    await context.routeWebSocket(/.*/, (ws) => {
      if (isAllowedOrigin(ws.url(), port)) ws.connectToServer()
      else void ws.close({ code: 1008, reason: 'blocked' })
    })
    context.on('page', (popup) => {
      // window.open などで増えたタブは閉じる。撮影対象は最初のページだけ
      if (context.pages().length > 1) void popup.close().catch(() => undefined)
    })
  }

  /**
   * route.continue() だとブラウザが内部でたどるリダイレクトの先は検査されない。
   * 許可オリジンへのリクエストは自分で取得して（リダイレクトは追わない）Location を検査し、
   * 許可オリジンなら応答をそのまま返す（ブラウザの次のリクエストがまたここを通る）。
   */
  private async handleRoute(route: Route, port: number): Promise<void> {
    const requestUrl = route.request().url()
    if (isLocalOnlyUrl(requestUrl)) return route.continue()
    if (!isAllowedOrigin(requestUrl, port)) return route.abort('blockedbyclient')
    // 待ち時間も含めた全体の上限。順番待ちの間に切れたら待ちをやめる
    const abortController = new AbortController()
    const timer = setTimeout(() => abortController.abort(), GAME_REQUEST_TIMEOUT_MS)
    const lease: FetchLease = { bytes: 0 }
    let hasSlot = false
    try {
      // route.fetch は本文を全部メモリに読んでから返すため、終わらない chunked 応答でサーバが落ちる。
      // 自分で取得して、読みながら上限で打ち切る（リダイレクトも追わない）
      await this.fetchLimiter.acquire(abortController.signal)
      hasSlot = true
      const response = await fetchFromGame(route.request(), port, this.fetchLimiter, lease, abortController.signal)
      clearTimeout(timer)
      if (response === 'too-large') return await route.abort('blockedbyclient')
      const location = response.headers['location']
      if (response.status >= 300 && response.status < 400 && location !== undefined) {
        // 相対 URL はリクエストの URL を基準に解決してから検査する
        const target = parseUrl(new URL(location, requestUrl).href)
        if (!target || !isAllowedOrigin(target.href, port)) return await route.abort('blockedbyclient')
      }
      await this.fetchLimiter.fulfillExclusively(response.body.length, () => route.fulfill({ status: response.status, headers: addContainmentCsp(response.headers), body: response.body }))
    } catch {
      await route.abort('failed').catch(() => undefined)
    } finally {
      clearTimeout(timer)
      if (hasSlot) this.fetchLimiter.release(lease)
    }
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

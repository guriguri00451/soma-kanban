import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import type { Server as HttpServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { LAUNCH_CODE_FRAGMENT_KEY } from '@soma-kanban/shared'
import { serve } from '@hono/node-server'
import { refreshStaleOverviews } from './ai/startup.js'
import { createApp } from './http/app.js'
import { openDevAuthState, resolveDevRun } from './dev-auth.js'
import { createDevProxyProbe, describeUnverifiedDevProxy, verifyDevProxy } from './dev-proxy-probe.js'
import { createAuthContext } from './http/security/auth.js'
import { DEV_ORIGINS_ENV, parseDevOrigins } from './http/security/guard.js'
import { openInBrowser, shouldOpenBrowser } from './launch-browser.js'
import { importLoginShellPath } from './login-shell-path.js'
import { createServices } from './services.js'
import { openStore } from './store/index.js'
import { attachWebSocket } from './ws/index.js'

const DEFAULT_PORT = 4317
// SessionManager が子プロセスを止めきるまでの猶予（SIGHUP→3秒→SIGKILL）より長くとる
const SHUTDOWN_TIMEOUT_MS = 15_000
// 外部から到達できないよう loopback のみで待ち受ける（アーキテクチャ上の必須要件）
const HOST = '127.0.0.1'

importLoginShellPath()

const port = Number(process.env.PORT ?? DEFAULT_PORT)
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`PORT must be an integer between 1 and 65535 (got "${process.env.PORT}")`)
  process.exit(1)
}

// マスタートークンはブラウザにも画面にも出さない。ブラウザには 1 回限りの起動コードだけ渡す
const token = randomBytes(32).toString('hex')
// 本番（`npm start` が NODE_ENV=production を付ける）では、設定されていても効かせない
const isProduction = process.env.NODE_ENV === 'production'
let devOrigins: readonly string[] = []
if (isProduction) {
  if (process.env[DEV_ORIGINS_ENV]) console.warn(`${DEV_ORIGINS_ENV} is ignored in production`)
} else {
  try {
    devOrigins = parseDevOrigins(process.env[DEV_ORIGINS_ENV])
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
// SOMA_KANBAN_HOME は openStore が見る。dev-auth の保存先も同じ home を使う
const store = openStore()
const devRun = resolveDevRun(process.env)
// 本番（devRun === null）では dev-auth の関数を一切呼ばない＝復元も保存もしない
const devAuthState = devRun === null ? null : openDevAuthState({ home: store.home, runId: devRun.runId })
const auth = createAuthContext({
  token,
  port,
  devOrigins,
  restoredSessions: devAuthState?.restoredSessions,
  onSessionIssued: devAuthState ? (digest, expiresAt) => devAuthState.recordSession(digest, expiresAt) : undefined,
})
// dev の画面オリジンを別のプロセスが先に取っていると、起動コードがそのページに渡る。開く前に proxy がここへ届くか確かめる
const devProxyProbe = devOrigins.length > 0 ? createDevProxyProbe() : undefined
const webDistDir = fileURLToPath(new URL('../../web/dist', import.meta.url))
const services = createServices({ store, auth, serverUrl: `http://${HOST}:${port}` })
const app = createApp({
  token,
  port,
  auth,
  services,
  webDistDir: existsSync(webDistDir) ? webDistDir : undefined,
  devProxyProbe,
})

async function announceLaunchUrl(): Promise<void> {
  // フラグメントはサーバにも Referer にも送られない（アクセスログに残らない）。ただしブラウザの履歴・セッション復元には残るので、web 側が読んだ直後に history.replaceState で消す
  // 開発時は Vite の画面（dev 許可オリジン）を開く。その画面が proxy 経由でこのサーバへ繋ぐ
  const baseUrl = devOrigins[0] ?? `http://${HOST}:${port}`
  if (devProxyProbe) {
    const verdict = await verifyDevProxy({ origin: baseUrl, probe: devProxyProbe })
    if (verdict !== 'verified') {
      console.error(describeUnverifiedDevProxy(verdict, baseUrl))
      return
    }
  }
  const url = `${baseUrl}/#${LAUNCH_CODE_FRAGMENT_KEY}=${auth.launchCode}`
  // 起動コード付き URL を出すのはここ 1 回だけ（ブラウザが開けない場合に手で開くため）
  console.log(`soma-kanban server listening. Open: ${url}`)
  const isBrowserToOpen = shouldOpenBrowser({
    platform: process.platform,
    noOpen: process.env.SOMA_KANBAN_NO_OPEN,
    devRun,
    isFirstLaunchOfRun: devAuthState?.isFirstLaunchOfRun ?? true,
  })
  if (isBrowserToOpen) openInBrowser(url)
}

const server = serve({ fetch: app.fetch, hostname: HOST, port }, () => {
  // 概要の生成は数分かかり得る。待つとサーバの起動が遅れるので、結果を待たずに裏で走らせる
  refreshStaleOverviews({ store, contextStore: services.ai.contextStore, runAgent: services.ai.runAgent }).catch(() => {
    console.warn('プロジェクト概要の自動生成に失敗しました')
  })
  // dev では Vite の起動を待つことがある。サーバの起動は止めない
  void announceLaunchUrl()
})

// serve() の戻り値は http.Server | Http2Server の union だが、createServer を渡していないので実体は http.Server
const webSocket = attachWebSocket(server as HttpServer, services, auth)

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use on ${HOST}. Stop the other process or set PORT to a free port.`)
  } else {
    console.error(`Server failed to start: ${error.code ?? error.name}`)
  }
  process.exit(1)
})

let isShuttingDown = false
async function shutdown(): Promise<void> {
  const forceExit = setTimeout(() => {
    console.error(`shutdown did not finish within ${SHUTDOWN_TIMEOUT_MS}ms; exiting`)
    process.exit(1)
  }, SHUTDOWN_TIMEOUT_MS)
  forceExit.unref()
  try {
    // 最初に WS を 1001 で閉じる。開きっぱなしの WS があると server.close() が終わらないのと、
    // サービス停止中に新しい購読が入らないようにするため
    await webSocket.close()
  } catch (error) {
    console.error('websocket close failed:', error instanceof Error ? error.message : String(error))
  }
  // 残りの接続で close が終わらなくても、サービスの停止は待つ
  server.close()
  try {
    await services.shutdown()
    process.exit(0)
  } catch (error) {
    console.error('shutdown failed:', error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    // 2回目のシグナルは、待たずに即終了する
    if (isShuttingDown) process.exit(1)
    isShuttingDown = true
    void shutdown()
  })
}

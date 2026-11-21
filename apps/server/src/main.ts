import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { createApp } from './http/app.js'
import { generateToken } from './http/security/guard.js'

const DEFAULT_PORT = 4317
// 外部から到達できないよう loopback のみで待ち受ける（アーキテクチャ上の必須要件）
const HOST = '127.0.0.1'

const port = Number(process.env.PORT ?? DEFAULT_PORT)
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`PORT must be an integer between 1 and 65535 (got "${process.env.PORT}")`)
  process.exit(1)
}

const token = generateToken()
const webDistDir = fileURLToPath(new URL('../../web/dist', import.meta.url))
const app = createApp({ token, port, webDistDir: existsSync(webDistDir) ? webDistDir : undefined })

const server = serve({ fetch: app.fetch, hostname: HOST, port }, () => {
  const url = `http://${HOST}:${port}/?token=${token}`
  // トークン付き URL を出すのはここ 1 回だけ（ブラウザが開けない場合に手で開くため）
  console.log(`soma-kanban server listening. Open: ${url}`)
  if (process.env.SOMA_KANBAN_NO_OPEN !== '1' && process.platform === 'darwin') {
    execFile('open', [url], (error) => {
      // error.message にはコマンド引数（= トークン）が含まれるので出さない
      if (error) console.error('Could not open the browser automatically; use the URL above.')
    })
  }
})

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use on ${HOST}. Stop the other process or set PORT to a free port.`)
  } else {
    console.error(`Server failed to start: ${error.code ?? error.name}`)
  }
  process.exit(1)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0))
    // 開きっぱなしの接続（WS 等）で close が終わらなくても終了できるようにする
    setTimeout(() => process.exit(0), 3000).unref()
  })
}

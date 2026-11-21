import { serve } from '@hono/node-server'
import { app } from './app.js'

const DEFAULT_PORT = 4317
// 外部から到達できないよう loopback のみで待ち受ける（アーキテクチャ上の必須要件）
const HOST = '127.0.0.1'

const port = Number(process.env.PORT ?? DEFAULT_PORT)

serve({ fetch: app.fetch, hostname: HOST, port }, (info) => {
  console.log(`soma-kanban server listening on http://${HOST}:${info.port}`)
})

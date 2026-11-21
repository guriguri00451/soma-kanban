import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

export function contentTypeFor(file: string): string {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}

/**
 * URL パスを root 配下の相対セグメントに直す。root から出る可能性のあるものは undefined。
 * 生のパスに `%2f` / `%5c` が含まれるものも拒否する（デコード後に区切りとして解釈されるのを避けるため）。
 */
export function resolveSegments(rawPath: string): string[] | undefined {
  if (/%2f|%5c/i.test(rawPath)) return undefined
  let decoded: string
  try {
    decoded = decodeURIComponent(rawPath)
  } catch {
    return undefined
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return undefined
  const segments = decoded.split('/').filter((segment) => segment !== '' && segment !== '.')
  if (segments.includes('..')) return undefined
  return segments
}

async function realpathOrUndefined(target: string): Promise<string | undefined> {
  try {
    return await fs.promises.realpath(target)
  } catch {
    return undefined
  }
}

async function locateFile(realRoot: string, segments: string[]): Promise<string | undefined> {
  let file = await realpathOrUndefined(path.join(realRoot, ...segments))
  if (!file) return undefined
  // シンボリックリンクで root の外へ出るものを弾くため、実体のパスで再確認する
  if (file !== realRoot && !file.startsWith(realRoot + path.sep)) return undefined
  let stat = await fs.promises.stat(file)
  if (stat.isDirectory()) {
    file = path.join(file, 'index.html')
    const indexReal = await realpathOrUndefined(file)
    if (!indexReal || !indexReal.startsWith(realRoot + path.sep)) return undefined
    file = indexReal
    stat = await fs.promises.stat(file)
  }
  return stat.isFile() ? file : undefined
}

export interface StaticServer {
  close(): Promise<void>
}

export async function startStaticServer(rootDir: string, port: number): Promise<StaticServer> {
  const realRoot = await fs.promises.realpath(rootDir)
  const server = http.createServer((req, res) => {
    const notFound = () => {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Not Found')
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' })
      res.end()
      return
    }
    const rawPath = (req.url ?? '/').split(/[?#]/)[0] ?? '/'
    const segments = resolveSegments(rawPath)
    if (!segments) return notFound()
    locateFile(realRoot, segments).then(
      (file) => {
        if (!file) return notFound()
        res.writeHead(200, { 'Content-Type': contentTypeFor(file), 'Cache-Control': 'no-store' })
        if (req.method === 'HEAD') return res.end()
        const stream = fs.createReadStream(file)
        stream.on('error', () => res.destroy())
        stream.pipe(res)
      },
      () => notFound(),
    )
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  return {
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        // keep-alive 接続が残ると close が終わらないため
        server.closeAllConnections()
      }),
  }
}

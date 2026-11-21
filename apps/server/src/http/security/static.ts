import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
}

export interface StaticFile {
  body: Buffer
  contentType: string
}

function isInside(root: string, target: string): boolean {
  return target === root || target.startsWith(root + path.sep)
}

// 不正と判断できるパスは null（= 404）。SPA フォールバックはここでは行わない
function decodeSafePath(rawPathname: string): string | null {
  // %2f は区切りとして解釈されうるので、デコード前に一律拒否する
  if (/%2f|%5c/i.test(rawPathname)) return null
  let decoded: string
  try {
    decoded = decodeURIComponent(rawPathname)
  } catch {
    return null
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null
  const segments = decoded.split('/')
  // ドットファイル（.git 等）と ".." は配信しない
  if (segments.some((segment) => segment.startsWith('.'))) return null
  return decoded
}

async function readIfFile(filePath: string): Promise<Buffer | null> {
  try {
    if (!(await stat(filePath)).isFile()) return null
    return await readFile(filePath)
  } catch {
    return null
  }
}

export async function loadStaticFile(
  webDistDir: string,
  rawPathname: string,
): Promise<StaticFile | null> {
  const decoded = decodeSafePath(rawPathname)
  if (decoded === null) return null

  let root: string
  try {
    root = await realpath(webDistDir)
  } catch {
    return null
  }

  const requested = decoded.replace(/^\/+/, '')
  const candidate = path.resolve(root, requested)
  if (!isInside(root, candidate)) return null

  if (requested !== '') {
    try {
      // シンボリックリンクで root の外へ出るものを弾くため、実体のパスで再確認する
      const real = await realpath(candidate)
      if (!isInside(root, real)) return null
      const body = await readIfFile(real)
      if (body) {
        const contentType =
          CONTENT_TYPES[path.extname(real).toLowerCase()] ?? 'application/octet-stream'
        return { body, contentType }
      }
    } catch {
      // 存在しない: 下の SPA フォールバック判定へ
    }
    // 拡張子つきの欠落ファイル（/package.json 等）は SPA ルートではないので 404。
    // URL 正規化で "/../x.json" が "/x.json" になった場合もここで落ちる
    if (path.extname(requested) !== '') return null
  }

  const index = await readIfFile(path.join(root, 'index.html'))
  return index ? { body: index, contentType: CONTENT_TYPES['.html']! } : null
}

export const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  // ▶ Play の iframe は別オリジンなので、こちらが他サイトの iframe に埋め込まれるのだけを防ぐ
  'X-Frame-Options': 'SAMEORIGIN',
  'Content-Security-Policy': [
    "default-src 'self'",
    "connect-src 'self' ws://127.0.0.1:* ws://localhost:*",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    'frame-src http://127.0.0.1:* http://localhost:*',
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self'",
  ].join('; '),
}

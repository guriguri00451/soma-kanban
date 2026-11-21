import type { IncomingHttpHeaders } from 'node:http'
import {
  extractCookieToken,
  isAllowedHost,
  isAllowedOrigin,
  isValidToken,
} from './guard.js'

export type UpgradeVerdict = { ok: true } | { ok: false; status: 400 | 401 | 403 }

// ブラウザの WS は Cookie が自動で付くため CSRF 相当（Cross-Site WebSocket Hijacking）になる。
// そのため HTTP と違い Origin を必須にする。クエリのトークンは URL が残るので見ない（url は未使用）
export function verifyUpgrade(
  req: { headers: IncomingHttpHeaders; url?: string },
  config: { token: string; port: number },
): UpgradeVerdict {
  const { host, origin, cookie } = req.headers
  if (!isAllowedHost(host, config.port)) return { ok: false, status: 403 }
  if (typeof origin !== 'string' || !isAllowedOrigin(origin, config.port)) {
    return { ok: false, status: 403 }
  }
  if (!isValidToken(extractCookieToken(cookie), config.token)) return { ok: false, status: 401 }
  return { ok: true }
}

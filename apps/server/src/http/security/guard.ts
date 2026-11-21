import { createHash, timingSafeEqual } from 'node:crypto'

// 長さの違いで比較時間が変わらないよう、両者を SHA-256 で同じ長さに揃えてから比較する
export function isValidToken(candidate: string | undefined | null, expected: string): boolean {
  if (typeof candidate !== 'string' || candidate.length === 0) return false
  const a = createHash('sha256').update(candidate).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

export function isAllowedHost(host: string | undefined, port: number): boolean {
  if (typeof host !== 'string') return false
  const normalized = host.toLowerCase()
  return normalized === `127.0.0.1:${port}` || normalized === `localhost:${port}`
}

// Origin は大文字小文字・末尾スラッシュ等の揺れを許さず完全一致だけ通す（"null" も弾かれる）
export function isAllowedOrigin(origin: string, port: number): boolean {
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`
}

export function extractBearerToken(authorizationHeader: string | undefined): string | undefined {
  if (!authorizationHeader) return undefined
  const match = /^Bearer +(\S+)$/i.exec(authorizationHeader)
  return match?.[1]
}

// "/API/x"・"//api/x"・"/api%2Fx"・"/%61pi/x" のような表記ゆれを同じ API パスとして扱うための正規化。
// 認証の要否を決める側が、ルータより広く「API らしい」と判定する（取りこぼしを防ぐ）ため
export function normalizePathForGuard(rawPathname: string): string {
  let decoded = rawPathname
  // 二重エンコード（%252f）も潰すため、変化しなくなるまでデコードする（上限つき）
  for (let i = 0; i < 3; i++) {
    try {
      const next = decodeURIComponent(decoded)
      if (next === decoded) break
      decoded = next
    } catch {
      break
    }
  }
  return decoded.replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase()
}

export function isApiLikePath(rawPathname: string): boolean {
  const normalized = normalizePathForGuard(rawPathname)
  return normalized === '/api' || normalized.startsWith('/api/')
}

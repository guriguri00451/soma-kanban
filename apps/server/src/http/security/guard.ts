import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export const TOKEN_COOKIE_NAME = 'soma_kanban_token'

export function generateToken(): string {
  return randomBytes(32).toString('hex')
}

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

export function extractCookieToken(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader) return undefined
  for (const part of cookieHeader.split(';')) {
    const separatorIndex = part.indexOf('=')
    if (separatorIndex === -1) continue
    if (part.slice(0, separatorIndex).trim() === TOKEN_COOKIE_NAME) {
      return part.slice(separatorIndex + 1).trim()
    }
  }
  return undefined
}

export function extractBearerToken(authorizationHeader: string | undefined): string | undefined {
  if (!authorizationHeader) return undefined
  const match = /^Bearer +(\S+)$/i.exec(authorizationHeader)
  return match?.[1]
}

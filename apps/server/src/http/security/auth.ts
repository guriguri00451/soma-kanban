import { randomBytes } from 'node:crypto'
import { isValidToken } from './guard.js'
import { HookTokenRegistry } from './hook-tokens.js'

export const LAUNCH_CODE_TTL_MS = 120_000
export const WS_TICKET_TTL_MS = 30_000

export interface AuthContextOptions {
  /** マスタートークン。hooks スクリプトとテスト用で、ブラウザには渡さない */
  token: string
  port: number
  /** 開発時だけ足す許可オリジン（parseDevOrigins の結果）。未指定なら厳格なまま */
  devOrigins?: readonly string[]
  /** 失効判定用の時計。テストで差し替えられるようにしてある（setTimeout を使わない） */
  now?: () => number
}

export interface AuthContext {
  readonly port: number
  readonly devOrigins: readonly string[]
  /** 起動 URL に入れる 1 回限りのコード */
  readonly launchCode: string
  /** コードが正しければ消費してセッショントークンを返す。それ以外は null */
  exchangeLaunchCode(code: string): string | null
  /** マスターまたは発行済みセッショントークンか */
  isAuthorizedToken(candidate: string | undefined): boolean
  /** hooks 専用トークン。T-010 が SessionManager に渡す */
  readonly hookTokens: HookTokenRegistry
  issueWsTicket(): string
  consumeTicket(ticket: string): boolean
}

export function createAuthContext(options: AuthContextOptions): AuthContext {
  const now = options.now ?? Date.now
  const launchCode = randomBytes(16).toString('hex')
  const launchCodeExpiresAt = now() + LAUNCH_CODE_TTL_MS
  let isLaunchCodeConsumed = false
  // 再起動で全て失効させたいので永続化しない
  const sessionTokens = new Set<string>()
  const ticketExpiries = new Map<string, number>()

  function pruneExpiredTickets(): void {
    const current = now()
    for (const [ticket, expiresAt] of ticketExpiries) {
      if (expiresAt <= current) ticketExpiries.delete(ticket)
    }
  }

  return {
    port: options.port,
    devOrigins: options.devOrigins ?? [],
    launchCode,
    hookTokens: new HookTokenRegistry(),

    exchangeLaunchCode(code) {
      if (isLaunchCodeConsumed || now() >= launchCodeExpiresAt) return null
      if (!isValidToken(code, launchCode)) return null
      // 検証後に即無効化する。失敗した試行では消費しない（総当たりは 128bit で現実的でない）
      isLaunchCodeConsumed = true
      const sessionToken = randomBytes(32).toString('hex')
      sessionTokens.add(sessionToken)
      return sessionToken
    },

    isAuthorizedToken(candidate) {
      if (typeof candidate !== 'string') return false
      // 短絡評価で「どれに一致したか」が時間に出ないよう、全件比較する
      let isMatched = isValidToken(candidate, options.token)
      for (const sessionToken of sessionTokens) {
        if (isValidToken(candidate, sessionToken)) isMatched = true
      }
      return isMatched
    },

    issueWsTicket() {
      pruneExpiredTickets()
      const ticket = randomBytes(16).toString('hex')
      ticketExpiries.set(ticket, now() + WS_TICKET_TTL_MS)
      return ticket
    },

    consumeTicket(ticket) {
      pruneExpiredTickets()
      let matchedTicket: string | undefined
      for (const issued of ticketExpiries.keys()) {
        if (isValidToken(ticket, issued)) matchedTicket = issued
      }
      if (matchedTicket === undefined) return false
      ticketExpiries.delete(matchedTicket)
      return true
    },
  }
}

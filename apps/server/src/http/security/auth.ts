import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { isValidToken } from './guard.js'
import { HookTokenRegistry } from './hook-tokens.js'

export const LAUNCH_CODE_TTL_MS = 120_000
export const WS_TICKET_TTL_MS = 30_000
/** 永続化（dev のみ）するセッションの絶対期限。延長はしない */
export const PERSISTED_SESSION_TTL_MS = 12 * 60 * 60 * 1000

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/

export interface SessionDigest { digest: string; expiresAt: number }

/** トークンは 256bit の乱数なので、塩なし SHA-256 でも元に戻せない */
export function digestToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export interface AuthContextOptions {
  /** マスタートークン。hooks スクリプトとテスト用で、ブラウザには渡さない */
  token: string
  port: number
  /** 開発時だけ足す許可オリジン（parseDevOrigins の結果）。未指定なら厳格なまま */
  devOrigins?: readonly string[]
  /** 失効判定用の時計。テストで差し替えられるようにしてある（setTimeout を使わない） */
  now?: () => number
  /** 前回の起動（dev の再起動前）に発行したセッションのダイジェスト。期限は照合時に効かせる */
  restoredSessions?: readonly SessionDigest[]
  /** 交換でセッションを発行したときに呼ぶ。渡すのはダイジェストだけで、トークン本体は渡さない */
  onSessionIssued?(digest: string, expiresAt: number): void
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
  // トークン本体は持たずダイジェストだけで照合する（HookTokenRegistry と同じ）。
  // 値は期限で、undefined はメモリだけのトークン（今どおり期限なし）
  const sessionExpiryByDigest = new Map<string, number | undefined>()
  for (const restored of options.restoredSessions ?? []) {
    // 長さの違うバッファは timingSafeEqual が例外にするので、形の合わないものは入れない
    if (!SHA256_HEX_PATTERN.test(restored.digest)) continue
    sessionExpiryByDigest.set(restored.digest, restored.expiresAt)
  }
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
      const sessionDigest = digestToken(sessionToken)
      sessionExpiryByDigest.set(sessionDigest, undefined)
      options.onSessionIssued?.(sessionDigest, now() + PERSISTED_SESSION_TTL_MS)
      return sessionToken
    },

    isAuthorizedToken(candidate) {
      if (typeof candidate !== 'string') return false
      // 短絡評価で「どれに一致したか」が時間に出ないよう、全件比較する
      let isMatched = isValidToken(candidate, options.token)
      if (candidate.length === 0) return isMatched
      const candidateDigest = Buffer.from(digestToken(candidate), 'hex')
      const current = now()
      for (const [sessionDigest, expiresAt] of sessionExpiryByDigest) {
        const isAlive = expiresAt === undefined || current < expiresAt
        if (timingSafeEqual(candidateDigest, Buffer.from(sessionDigest, 'hex')) && isAlive) isMatched = true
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

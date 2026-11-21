import { createHash, randomBytes } from 'node:crypto'

function digest(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

// hooks 専用のセッション別トークン。フル権限のマスタートークンを、エージェントの子孫プロセス
// （npm run dev・テスト・postinstall など）の環境変数へ渡さないために使う。
// トークン自体は保持せず SHA-256 ダイジェストだけをキーにする。Map の検索は「ダイジェスト」に対して
// 行われるので、トークンの先頭一致などが検索時間から推測されない（=== で直接比較しない）
export class HookTokenRegistry {
  private readonly sessionIdByDigest = new Map<string, string>()
  private readonly digestBySessionId = new Map<string, string>()

  /** 同じ sessionId で再発行すると、古いトークンは無効になる */
  issue(sessionId: string): string {
    this.revoke(sessionId)
    const token = randomBytes(32).toString('hex')
    const tokenDigest = digest(token)
    this.sessionIdByDigest.set(tokenDigest, sessionId)
    this.digestBySessionId.set(sessionId, tokenDigest)
    return token
  }

  revoke(sessionId: string): void {
    const tokenDigest = this.digestBySessionId.get(sessionId)
    if (tokenDigest === undefined) return
    this.sessionIdByDigest.delete(tokenDigest)
    this.digestBySessionId.delete(sessionId)
  }

  verify(token: string): { sessionId: string } | undefined {
    const sessionId = this.sessionIdByDigest.get(digest(token))
    return sessionId === undefined ? undefined : { sessionId }
  }
}

/**
 * hook 専用トークンの発行・失効。実体は T-004 側にある。
 * マスタートークンを子プロセスの環境に渡すと、孫プロセスまで全 API の権限を持ってしまうため、
 * `/api/hooks/*` だけに使える・そのセッションの ID にしか使えない・セッション終了で失効するトークンを別に発行する。
 */
export interface HookTokenIssuer {
  issue(sessionId: string): string
  revoke(sessionId: string): void
}

import { randomBytes } from 'node:crypto'

export const DEV_PROBE_PATH = '/api/dev-probe'
export const DEV_PROBE_HEADER = 'x-soma-kanban-dev-probe'

// Vite の初回起動（依存の事前バンドル）を待てる長さ。tsx watch の再起動では Vite は既に起きている
const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_INTERVAL_MS = 500
// 応答を返さずに接続を握り続ける相手で止まらないよう、1回ごとに打ち切る
const DEFAULT_REQUEST_TIMEOUT_MS = 2_000

/**
 * dev の画面オリジン（既定 5173）が本当にこのサーバへ proxy する Vite かを確かめるための目印。
 * 応答は変えず（いつも通り 401 になる）、乱数入りのリクエストが届いたことだけを覚える。
 * 新しい公開 API を足さないので、ほかのプロセスから見える振る舞いは増えない
 */
export interface DevProxyProbe {
  readonly nonce: string
  observe(pathname: string, headerValue: string | undefined): void
  isObserved(): boolean
}

export function createDevProxyProbe(nonce: string = randomBytes(16).toString('hex')): DevProxyProbe {
  let isObserved = false
  return {
    nonce,
    observe(pathname, headerValue) {
      if (pathname === DEV_PROBE_PATH && headerValue === nonce) isObserved = true
    },
    isObserved: () => isObserved,
  }
}

/**
 * verified: proxy 経由でこのサーバに届いた
 * foreign: 何かが応答したが、このサーバには届かなかった（別のプロセスがポートを使っている）
 * unreachable: 期限内に誰も応答しなかった（Vite が起動していない・失敗した）
 */
export type DevProxyVerdict = 'verified' | 'foreign' | 'unreachable'

export type ProbeFetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<unknown>

export interface VerifyDevProxyInput {
  origin: string
  probe: DevProxyProbe
  fetch?: ProbeFetch
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  timeoutMs?: number
  intervalMs?: number
  requestTimeoutMs?: number
}

export async function verifyDevProxy(input: VerifyDevProxyInput): Promise<DevProxyVerdict> {
  const fetchProbe = input.fetch ?? ((url, init) => fetch(url, init))
  const sleep = input.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = input.now ?? Date.now
  const deadline = now() + (input.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const url = `${input.origin}${DEV_PROBE_PATH}`
  for (;;) {
    let isResponded = false
    try {
      await fetchProbe(url, {
        headers: { [DEV_PROBE_HEADER]: input.probe.nonce },
        signal: AbortSignal.timeout(input.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS),
      })
      isResponded = true
    } catch {
      // 接続拒否・タイムアウトは「まだ起動していない」とみなして期限まで待つ
    }
    // 応答の中身では判定しない（偽装できる）。このサーバ側で目印を受け取ったかだけを見る
    if (input.probe.isObserved()) return 'verified'
    if (isResponded) return 'foreign'
    if (now() >= deadline) return 'unreachable'
    await sleep(input.intervalMs ?? DEFAULT_INTERVAL_MS)
  }
}

/** 起動コードを渡さなかった理由。URL（起動コード）は含めない */
export function describeUnverifiedDevProxy(verdict: Exclude<DevProxyVerdict, 'verified'>, origin: string): string {
  const reason =
    verdict === 'foreign'
      ? `${origin} is used by another process (requests there do not reach this server).`
      : `${origin} did not respond; the Vite dev server may have failed to start.`
  return `${reason} Not opening the browser and not printing the launch URL, so the launch code is not handed to it. Free the port and restart \`npm run dev\`.`
}

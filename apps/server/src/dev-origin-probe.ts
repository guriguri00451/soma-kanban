import { randomBytes } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { request } from 'node:http'
import { isValidToken } from './http/security/guard.js'

// dev で「Vite の proxy 経由でこのサーバへ届くか」を確かめるためだけの公開ルート（Issue #30）。
// 届いたかどうかはサーバ側で記録するので、応答の中身は信用しない
export const DEV_ORIGIN_PROBE_PATH = '/api/dev/origin-probe'
export const DEV_ORIGIN_PROBE_HEADER = 'x-soma-kanban-probe'

const NONCE_BYTES = 16

export interface DevOriginProbe {
  issueNonce(): string
  /** 発行済みの nonce なら受け取りを記録して true */
  receive(candidate: string | undefined): boolean
  hasReceived(nonce: string): boolean
}

export function createDevOriginProbe(): DevOriginProbe {
  // nonce は確認のたびに作る。別プロセスに見られても、次の確認では使えない
  const pending = new Set<string>()
  const received = new Set<string>()
  return {
    issueNonce() {
      const nonce = randomBytes(NONCE_BYTES).toString('hex')
      pending.add(nonce)
      return nonce
    },
    receive(candidate) {
      for (const nonce of pending) {
        if (!isValidToken(candidate, nonce)) continue
        pending.delete(nonce)
        received.add(nonce)
        return true
      }
      return false
    },
    hasReceived(nonce) {
      return received.has(nonce)
    },
  }
}

export type DevOriginCheckResult = 'verified' | 'foreign' | 'unreachable'

/** 1 アドレスへの probe の結果。answered は「何かが応答した」（このサーバに届いたかは別） */
type AddressProbeResult = 'answered' | 'refused'

export type SendProbe = (input: { address: string; family: number; port: number; host: string; nonce: string }) => Promise<AddressProbeResult>

export type ResolveAddresses = (hostname: string) => Promise<Array<{ address: string; family: number }>>

export interface VerifyDevOriginOptions {
  origin: string
  probe: DevOriginProbe
  /** Vite はサーバと並んで起動するので、立ち上がるまで待つ上限 */
  timeoutMs?: number
  retryIntervalMs?: number
  sendProbe?: SendProbe
  resolveAddresses?: ResolveAddresses
}

const DEFAULT_TIMEOUT_MS = 60_000
const DEFAULT_RETRY_INTERVAL_MS = 250
const REQUEST_TIMEOUT_MS = 2_000

/**
 * origin（例: http://localhost:5173）の全アドレスへ probe を送り、どれも別プロセスでないことを確かめる。
 * localhost は IPv4/IPv6 の両方に解決され、別々のプロセスが 127.0.0.1:5173 と [::1]:5173 を握れる。
 * ブラウザがどちらへ繋ぐかは選べないので、応答したアドレスはすべてこのサーバへ届く必要がある
 */
export async function verifyDevOrigin(options: VerifyDevOriginOptions): Promise<DevOriginCheckResult> {
  const { origin, probe } = options
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const retryIntervalMs = options.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS
  const sendProbe = options.sendProbe ?? sendHttpProbe
  const resolveAddresses = options.resolveAddresses ?? ((hostname) => lookup(hostname, { all: true }))
  const url = new URL(origin)
  const port = Number(url.port)
  const deadline = Date.now() + timeoutMs

  for (;;) {
    const addresses = await resolveAddresses(url.hostname)
    let hasVerified = false
    for (const { address, family } of addresses) {
      const nonce = probe.issueNonce()
      const result = await sendProbe({ address, family, port, host: url.host, nonce })
      if (result === 'refused') continue
      if (!probe.hasReceived(nonce)) return 'foreign'
      hasVerified = true
    }
    if (hasVerified) return 'verified'
    if (Date.now() + retryIntervalMs > deadline) return 'unreachable'
    await new Promise((resolve) => setTimeout(resolve, retryIntervalMs))
  }
}

// fetch では Host を差し替えられず接続先アドレスも選べないので node:http を使う
function sendHttpProbe(input: { address: string; family: number; port: number; host: string; nonce: string }): Promise<AddressProbeResult> {
  return new Promise((resolve) => {
    const req = request(
      {
        host: input.address,
        family: input.family,
        port: input.port,
        method: 'POST',
        path: DEV_ORIGIN_PROBE_PATH,
        // Vite の proxy は Host をそのまま渡す。サーバの Host 検査（dev 許可オリジン）を通すため origin の host を使う
        headers: { host: input.host, [DEV_ORIGIN_PROBE_HEADER]: input.nonce, 'content-length': '0' },
        timeout: REQUEST_TIMEOUT_MS,
      },
      (res) => {
        res.resume()
        // 受け取りの記録はハンドラが応答より先に行うので、応答ヘッダが来た時点で判定できる
        resolve('answered')
      },
    )
    // 接続できたのに応答しない相手も「このサーバではない」。ただし起動途中の Vite かもしれないので refused 扱いで待つ
    req.on('timeout', () => req.destroy(new Error('probe timed out')))
    req.on('error', () => resolve('refused'))
    req.end()
  })
}

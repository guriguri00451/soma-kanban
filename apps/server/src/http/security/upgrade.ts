import type { IncomingHttpHeaders } from 'node:http'
import { WS_TICKET_PARAM } from '@soma-kanban/shared'
import { isAllowedHost, isAllowedOrigin } from './guard.js'

export type UpgradeVerdict = { ok: true } | { ok: false; status: 400 | 401 | 403 }

// ブラウザの WS は Origin 検証が CSWSH 対策の要なので、HTTP と違い Origin を必須にする。
// 認証は 1 回限りの ticket のみ。Cookie・マスタートークン・セッショントークンは見ない
export function verifyUpgrade(
  req: { headers: IncomingHttpHeaders; url?: string },
  config: { port: number; devOrigins?: readonly string[]; consumeTicket: (ticket: string) => boolean },
): UpgradeVerdict {
  const { host, origin } = req.headers
  if (!isAllowedHost(host, config.port, config.devOrigins)) return { ok: false, status: 403 }
  if (typeof origin !== 'string' || !isAllowedOrigin(origin, config.port, config.devOrigins)) {
    return { ok: false, status: 403 }
  }
  let ticket: string | null
  try {
    ticket = new URL(req.url ?? '', 'http://localhost').searchParams.get(WS_TICKET_PARAM)
  } catch {
    return { ok: false, status: 400 }
  }
  if (!ticket || !config.consumeTicket(ticket)) return { ok: false, status: 401 }
  return { ok: true }
}

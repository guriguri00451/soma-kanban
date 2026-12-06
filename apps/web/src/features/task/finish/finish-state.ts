import { FINISH_HEAD_MISMATCH_MESSAGE, FINISH_HEAD_MISMATCH_STATUS } from '@soma-kanban/shared'
import { ApiError } from '../../../lib/api/client'

const SAFE_URL_PROTOCOLS: readonly string[] = ['https:', 'http:']

/** 外部 URL をリンクにしてよいときだけ正規化した文字列を返す。javascript: 等は `href` に出さない */
export function toSafeExternalUrl(value: string): string | undefined {
  try {
    const url = new URL(value)
    return SAFE_URL_PROTOCOLS.includes(url.protocol) ? url.href : undefined
  } catch {
    return undefined
  }
}

export type FinishFailure =
  /** 確認後にブランチの HEAD が動いた。プレビューを取り直して、もう一度確認させる */
  | { kind: 'head_mismatch' }
  /** 完了済みの再送・実行中など、server が固定文言で返す 409。HEAD 不一致とは別物 */
  | { kind: 'conflict'; message: string }
  | { kind: 'error'; message: string }

// server は専用コードを持たず、409 + message の固定文言で HEAD 不一致を知らせる（shared 参照）
export function classifyFinishError(error: unknown): FinishFailure {
  if (error instanceof ApiError && error.code === 'conflict' && error.status === FINISH_HEAD_MISMATCH_STATUS) {
    return error.message === FINISH_HEAD_MISMATCH_MESSAGE ? { kind: 'head_mismatch' } : { kind: 'conflict', message: error.message }
  }
  return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
}

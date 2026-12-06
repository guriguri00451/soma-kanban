import { isFinishMode, type FinishMode } from './models.js'

/** GET /api/tasks/:id/finish-preview */
export interface FinishPreview {
  mode: FinishMode
  branch: string
  baseBranch: string
  commitCount: number
  diffStat: string
  /** プレビュー時の HEAD。finish の expectedHead に渡して、確認後の変化を検出する */
  headSha: string
  /** 完了処理を実行できるか。名前は pr だけだった頃のままで、merge モードでも使う */
  canCreatePr: boolean
  /** canCreatePr が false のときだけ入る理由 */
  blockedReason?: string
}

/** POST /api/tasks/:id/finish。HEAD が expectedHead と違えば 409（code `conflict`、message `FINISH_HEAD_MISMATCH_MESSAGE`） */
export interface FinishRequest {
  expectedHead: string
}
export type FinishResponse =
  | { mode: 'pr'; prUrl: string }
  /** isLocalBaseUpdated が false のとき、push は済んでいるがローカルの base は古いまま（pull が必要） */
  | { mode: 'merge'; mergedSha: string; baseBranch: string; isLocalBaseUpdated: boolean }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const isString = (value: unknown): value is string => typeof value === 'string'
const isNonEmptyString = (value: unknown): value is string => isString(value) && value.length > 0

export function isFinishPreview(value: unknown): value is FinishPreview {
  if (!isRecord(value)) return false
  return (
    isFinishMode(value.mode) &&
    isNonEmptyString(value.branch) &&
    isNonEmptyString(value.baseBranch) &&
    typeof value.commitCount === 'number' &&
    Number.isInteger(value.commitCount) &&
    value.commitCount >= 0 &&
    // 差分が無いと diff --stat は空になるので空文字を許す
    isString(value.diffStat) &&
    isNonEmptyString(value.headSha) &&
    typeof value.canCreatePr === 'boolean' &&
    (value.blockedReason === undefined || isNonEmptyString(value.blockedReason))
  )
}

export function isFinishRequest(value: unknown): value is FinishRequest {
  return isRecord(value) && isNonEmptyString(value.expectedHead)
}

export function isFinishResponse(value: unknown): value is FinishResponse {
  if (!isRecord(value)) return false
  if (value.mode === 'pr') return isNonEmptyString(value.prUrl)
  return (
    value.mode === 'merge' &&
    isNonEmptyString(value.mergedSha) &&
    isNonEmptyString(value.baseBranch) &&
    typeof value.isLocalBaseUpdated === 'boolean'
  )
}

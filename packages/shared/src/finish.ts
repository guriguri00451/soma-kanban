/** GET /api/tasks/:id/finish-preview */
export interface FinishPreview {
  branch: string
  baseBranch: string
  commitCount: number
  diffStat: string
  /** プレビュー時の HEAD。finish の expectedHead に渡して、確認後の変化を検出する */
  headSha: string
  canCreatePr: boolean
  /** canCreatePr が false のときだけ入る理由 */
  blockedReason?: string
}

/** POST /api/tasks/:id/finish。HEAD が expectedHead と違えば 409（code `conflict`、message `FINISH_HEAD_MISMATCH_MESSAGE`） */
export interface FinishRequest {
  expectedHead: string
}
export interface FinishResponse {
  prUrl: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const isString = (value: unknown): value is string => typeof value === 'string'
const isNonEmptyString = (value: unknown): value is string => isString(value) && value.length > 0

export function isFinishPreview(value: unknown): value is FinishPreview {
  if (!isRecord(value)) return false
  return (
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
  return isRecord(value) && isNonEmptyString(value.prUrl)
}

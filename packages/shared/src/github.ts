export interface GithubIssueRef {
  owner: string
  repo: string
  number: number
}

// github.com 以外（Enterprise など）は対象外。ここを緩めると gh に任意ホストを渡すことになる
const ISSUE_URL_PATTERN = /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})\/issues\/(\d{1,9})\/?(?:[?#].*)?$/

/** 前後の空白を除いた文字列全体が github.com の Issue URL のときだけ返す（文中の URL は対象にしない） */
export function parseGithubIssueUrl(text: string): GithubIssueRef | undefined {
  const match = ISSUE_URL_PATTERN.exec(text.trim())
  if (!match) return undefined
  const repo = match[2]!
  if (repo === '.' || repo === '..') return undefined
  return { owner: match[1]!, repo, number: Number(match[3]) }
}

export const MAX_GITHUB_LABELS = 10
export const MAX_GITHUB_LABEL_LENGTH = 50
export const MAX_BASE_BRANCH_LENGTH = 200

/** ラベルは gh の引数と GitHub 上の表示にそのまま出るので、制御文字とカンマ（gh が区切りに使う）を許さない */
export function isValidGithubLabel(label: string): boolean {
  return label.length > 0 && label.length <= MAX_GITHUB_LABEL_LENGTH && !/[\x00-\x1f\x7f,]/.test(label) && label === label.trim()
}

/** git の ref として安全なブランチ名か（`-` 始まり・`..`・空白や制御文字・`@{` などを弾く） */
export function isValidBranchName(name: string): boolean {
  if (name.length === 0 || name.length > MAX_BASE_BRANCH_LENGTH) return false
  if (name.startsWith('-') || name.startsWith('/') || name.endsWith('/') || name.endsWith('.') || name.endsWith('.lock')) return false
  if (name.includes('..') || name.includes('//') || name.includes('@{') || name === '@') return false
  return !/[\x00-\x20\x7f~^:?*[\\]/.test(name)
}

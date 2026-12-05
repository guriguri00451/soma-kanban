import { execFile } from 'node:child_process'
import type { FinishPreview } from '@soma-kanban/shared'

/**
 * Done（push + PR）の入口。`integration.ts` の許可リストとは別にして、外向きの操作はここだけに閉じ込める。
 * 実行を許すのは「読み取りの git」「push」「gh auth status」「gh pr create」だけで、それ以外は実行前に弾く
 */
const READ_ONLY_GIT: ReadonlySet<string> = new Set(['rev-parse', 'rev-list', 'diff', 'symbolic-ref', 'show-ref'])
const GH_ALLOWED: readonly (readonly string[])[] = [['auth', 'status'], ['pr', 'create']]

const COMMAND_TIMEOUT_MS = 60_000
const MAX_BUFFER_BYTES = 4 * 1024 * 1024
const MAX_DIFF_STAT_LENGTH = 20_000
const MAX_PR_TITLE_LENGTH = 200
const MAX_PR_BODY_LENGTH = 10_000

/** push してよいのはタスクの作業ブランチ（`task/...`）だけ。保護ブランチの拒否は接頭辞の検査が崩れたときの二重の備え */
const TASK_BRANCH_PREFIX = 'task/'
const PROTECTED_BRANCHES: ReadonlySet<string> = new Set(['main', 'master', 'develop', 'HEAD'])
const PROTECTED_PREFIXES: readonly string[] = ['orch/', 'release/', 'hotfix/']
// 先頭が英数字なら `-` 始まりの引数インジェクションは起きない。`..`・`//`・`.lock` 終端などの不正な ref 名は別途弾く
const SAFE_BRANCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/
const COMMIT_SHA_PATTERN = /^[0-9a-f]{40,64}$/
const PR_URL_PATTERN = /^https:\/\/[^\s]+$/

export type FinishErrorKind =
  | 'invalid_branch'
  | 'busy'
  | 'head_mismatch'
  | 'already_done'
  | 'cannot_create_pr'
  | 'push_failed'
  | 'pr_failed'

/** 利用者へ返してよい固定文言だけを持つ。CLI の出力・パス・認証情報は入れない */
export const FINISH_ERROR_MESSAGES: Readonly<Record<FinishErrorKind, string>> = {
  invalid_branch: 'このブランチは push できません（保護ブランチ、または不正なブランチ名です）',
  busy: 'このタスクは完了処理の実行中です',
  head_mismatch: 'ブランチの内容が確認後に変わりました。プレビューを取り直してください',
  already_done: 'このタスクは完了処理が済んでいます',
  cannot_create_pr: 'PR を作れません（gh が無い、または未ログインです）',
  push_failed: 'push に失敗しました',
  pr_failed: 'PR の作成に失敗しました',
}

export class FinishError extends Error {
  readonly kind: FinishErrorKind
  constructor(kind: FinishErrorKind) {
    super(FINISH_ERROR_MESSAGES[kind])
    this.name = 'FinishError'
    this.kind = kind
  }
}

const BLOCKED_GH_MISSING = 'PR を作れません（gh が見つかりません）'
const BLOCKED_GH_LOGGED_OUT = 'PR を作れません（gh にログインしていません）'
const BLOCKED_NO_COMMITS = '基準ブランチからのコミットが無いため PR を作れません'
const BLOCKED_NO_BASE = '基準ブランチを特定できないため PR を作れません'
const BLOCKED_BRANCH_NOT_CHECKED_OUT = 'この作業フォルダは Task.branch とは別のブランチを checkout しているため PR を作れません'
const BLOCKED_INVALID_BRANCH = FINISH_ERROR_MESSAGES.invalid_branch
const FALLBACK_BASE_BRANCH = 'main'

/** 入口の検査。空・保護ブランチ・`-` 始まりなどの不正な名前は push も gh も呼ぶ前に拒否する */
export function assertPushableBranch(branch: string): void {
  const isUnsafeName =
    !SAFE_BRANCH_PATTERN.test(branch) ||
    branch.includes('..') ||
    branch.includes('//') ||
    branch.endsWith('/') ||
    branch.endsWith('.') ||
    branch.endsWith('.lock') ||
    branch.includes('/.')
  const isTaskBranch = branch.startsWith(TASK_BRANCH_PREFIX)
  const isProtected = PROTECTED_BRANCHES.has(branch) || PROTECTED_PREFIXES.some((prefix) => branch.startsWith(prefix))
  if (isUnsafeName || isProtected || !isTaskBranch) throw new FinishError('invalid_branch')
}

interface CommandResult {
  isOk: boolean
  stdout: string
  /** コマンド自体が存在しない（ENOENT） */
  isMissing: boolean
}

function runCommand(command: string, args: string[], cwd: string): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        cwd,
        timeout: COMMAND_TIMEOUT_MS,
        maxBuffer: MAX_BUFFER_BYTES,
        // 対話プロンプトで固まらないようにする。認証情報は親の環境をそのまま使い、こちらからは足さない
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
      },
      (error, stdout) => {
        const isMissing = (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
        resolve({ isOk: !error, stdout: String(stdout), isMissing })
      },
    )
  })
}

async function readGit(args: string[], cwd: string): Promise<string | undefined> {
  if (!READ_ONLY_GIT.has(args[0] ?? '')) throw new RangeError('許可されていない git の読み取りです')
  const result = await runCommand('git', args, cwd)
  return result.isOk ? result.stdout.trim() : undefined
}

async function pushBranch(worktreePath: string, headSha: string, branch: string): Promise<boolean> {
  // 送るのは確認済みのコミットだけ。HEAD が確認後に動いても、確認していないコミットは公開されない
  const args = ['push', '-u', 'origin', `${headSha}:refs/heads/${branch}`]
  return (await runCommand('git', args, worktreePath)).isOk
}

async function runGh(args: string[], cwd: string): Promise<CommandResult> {
  const isAllowed = GH_ALLOWED.some((allowed) => allowed.every((word, index) => args[index] === word))
  if (!isAllowed) throw new RangeError('許可されていない gh のサブコマンドです')
  return runCommand('gh', args, cwd)
}

async function checkGh(cwd: string): Promise<string | undefined> {
  const result = await runGh(['auth', 'status'], cwd)
  if (result.isOk) return undefined
  return result.isMissing ? BLOCKED_GH_MISSING : BLOCKED_GH_LOGGED_OUT
}

async function refExists(cwd: string, ref: string): Promise<boolean> {
  return (await readGit(['show-ref', '--verify', '--quiet', ref], cwd)) !== undefined
}

async function resolveBase(cwd: string): Promise<{ branch: string; compareRef: string } | undefined> {
  const remoteHead = await readGit(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], cwd)
  const candidates = [remoteHead?.replace(/^origin\//, ''), 'main', 'master'].filter((name): name is string => name !== undefined && name !== '')
  for (const candidate of candidates) {
    if (!SAFE_BRANCH_PATTERN.test(candidate)) continue
    // push 済みの基準に対する差分を見せたいので、リモート追跡ブランチを優先する
    if (await refExists(cwd, `refs/remotes/origin/${candidate}`)) return { branch: candidate, compareRef: `origin/${candidate}` }
    if (await refExists(cwd, `refs/heads/${candidate}`)) return { branch: candidate, compareRef: candidate }
  }
  return undefined
}

export interface FinishTarget {
  taskId: string
  worktreePath: string
  branch: string
}

export interface FinishService {
  preview(target: FinishTarget): Promise<FinishPreview>
  /** `expectedHead` が Task.branch の先頭と一致するときだけ push + PR 作成。PR の URL を返す */
  finish(target: FinishTarget & { title: string; description: string; expectedHead: string }): Promise<{ prUrl: string }>
}

function sanitizeText(text: string, maxLength: number): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, maxLength)
}

export function createFinishService(): FinishService {
  // 同一タスクの二重実行（push と PR 作成の重複）を防ぐ。プロセス内の Set で足りる（サーバは単一プロセス）
  const inFlightTaskIds = new Set<string>()

  // HEAD ではなく Task.branch の ref を解決する。別ブランチを checkout していても、ラベルと中身を食い違わせない
  async function readBranchHead(worktreePath: string, branch: string): Promise<string> {
    const head = await readGit(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], worktreePath)
    if (head === undefined || !COMMIT_SHA_PATTERN.test(head)) throw new FinishError('push_failed')
    return head
  }

  async function assertCheckedOut(worktreePath: string, branch: string): Promise<void> {
    // Task.branch 以外が checkout されていると、別ブランチの内容を公開してしまう
    if (!(await isCheckedOut(worktreePath, branch))) throw new FinishError('invalid_branch')
  }

  async function isCheckedOut(worktreePath: string, branch: string): Promise<boolean> {
    return (await readGit(['symbolic-ref', '--short', 'HEAD'], worktreePath)) === branch
  }

  return {
    async preview({ worktreePath, branch }) {
      let blockedReason: string | undefined
      let isValidName = true
      try {
        assertPushableBranch(branch)
      } catch {
        isValidName = false
        blockedReason = BLOCKED_INVALID_BRANCH
      }
      const headSha = isValidName ? ((await readGit(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], worktreePath)) ?? '') : ''
      const base = await resolveBase(worktreePath)
      let commitCount = 0
      let diffStat = ''
      if (base !== undefined && headSha !== '') {
        const count = Number(await readGit(['rev-list', '--count', `${base.compareRef}..${headSha}`, '--'], worktreePath))
        commitCount = Number.isInteger(count) && count >= 0 ? count : 0
        diffStat = ((await readGit(['diff', '--stat', `${base.compareRef}...${headSha}`, '--'], worktreePath)) ?? '').slice(0, MAX_DIFF_STAT_LENGTH)
      }
      if (blockedReason === undefined && headSha === '') blockedReason = 'ブランチの状態を読み取れません'
      if (blockedReason === undefined && !(await isCheckedOut(worktreePath, branch))) blockedReason = BLOCKED_BRANCH_NOT_CHECKED_OUT
      if (blockedReason === undefined && (base === undefined || base.branch === branch)) blockedReason = BLOCKED_NO_BASE
      if (blockedReason === undefined && commitCount === 0) blockedReason = BLOCKED_NO_COMMITS
      if (blockedReason === undefined) blockedReason = await checkGh(worktreePath)
      return {
        mode: 'pr',
        branch,
        baseBranch: base?.branch ?? FALLBACK_BASE_BRANCH,
        commitCount,
        diffStat,
        headSha: headSha === '' ? 'unknown' : headSha,
        canCreatePr: blockedReason === undefined,
        ...(blockedReason === undefined ? {} : { blockedReason }),
      }
    },

    async finish({ taskId, worktreePath, branch, title, description, expectedHead }) {
      assertPushableBranch(branch)
      if (inFlightTaskIds.has(taskId)) throw new FinishError('busy')
      inFlightTaskIds.add(taskId)
      try {
        await assertCheckedOut(worktreePath, branch)
        const head = await readBranchHead(worktreePath, branch)
        if (head !== expectedHead) throw new FinishError('head_mismatch')
        // push してから PR を作れないと半端な状態が残るので、先に gh を確認する（push だけの縮退はしない）
        if ((await checkGh(worktreePath)) !== undefined) throw new FinishError('cannot_create_pr')
        const base = await resolveBase(worktreePath)
        if (base === undefined) throw new FinishError('cannot_create_pr')
        if (base.branch === branch) throw new FinishError('invalid_branch')

        if (!(await pushBranch(worktreePath, head, branch))) throw new FinishError('push_failed')

        const prTitle = sanitizeText(title, MAX_PR_TITLE_LENGTH) || branch
        const prBody = sanitizeText(description, MAX_PR_BODY_LENGTH)
        const created = await runGh(
          ['pr', 'create', '--base', base.branch, '--head', branch, `--title=${prTitle}`, `--body=${prBody}`],
          worktreePath,
        )
        const prUrl = created.stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '').pop()
        if (!created.isOk || prUrl === undefined || !PR_URL_PATTERN.test(prUrl)) throw new FinishError('pr_failed')
        return { prUrl }
      } finally {
        inFlightTaskIds.delete(taskId)
      }
    },
  }
}

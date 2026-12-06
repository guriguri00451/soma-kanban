import type { FinishMode, FinishPreview, FinishResponse } from '@soma-kanban/shared'
import { runCommand, type CommandResult } from './finish-command.js'
import { MERGE_BLOCKED_REASONS, inspectMerge, mergeAndPush, readLocalBase } from './finish-merge.js'

/**
 * Done の入口。`integration.ts` の許可リストとは別にして、外向きの操作は finish*.ts に閉じ込める。
 * PR モードで実行を許すのは「読み取りの git」「push」「gh auth status」「gh pr create」だけ。merge モードは finish-merge.ts
 */
const READ_ONLY_GIT: ReadonlySet<string> = new Set(['rev-parse', 'rev-list', 'diff', 'symbolic-ref', 'show-ref'])
const GH_ALLOWED: readonly (readonly string[])[] = [['auth', 'status'], ['pr', 'create']]

const MAX_DIFF_STAT_LENGTH = 20_000
const MAX_PR_TITLE_LENGTH = 200
const MAX_PR_BODY_LENGTH = 10_000

/** 作業ブランチとして扱うのは `task/...` だけ（merge モードで base を push するのは別扱い）。保護ブランチの拒否は接頭辞の検査が崩れたときの二重の備え */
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
  | 'merge_blocked'
  | 'merge_failed'

/** 利用者へ返してよい固定文言だけを持つ。CLI の出力・パス・認証情報は入れない */
export const FINISH_ERROR_MESSAGES: Readonly<Record<FinishErrorKind, string>> = {
  invalid_branch: 'このブランチは push できません（保護ブランチ、または不正なブランチ名です）',
  busy: 'このタスクは完了処理の実行中です',
  head_mismatch: 'ブランチの内容が確認後に変わりました。プレビューを取り直してください',
  already_done: 'このタスクは完了処理が済んでいます',
  cannot_create_pr: 'PR を作れません（gh が無い、または未ログインです）',
  push_failed: 'push に失敗しました',
  pr_failed: 'PR の作成に失敗しました',
  merge_blocked: 'マージできる状態ではありません',
  merge_failed: 'マージに失敗しました（git の設定を確認してください）',
}

export class FinishError extends Error {
  readonly kind: FinishErrorKind
  /** `message` は固定文言（FINISH_ERROR_MESSAGES / MERGE_BLOCKED_REASONS など）だけを渡す */
  constructor(kind: FinishErrorKind, message: string = FINISH_ERROR_MESSAGES[kind]) {
    super(message)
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
const MERGE_BLOCKED_NO_BASE = '基準ブランチを特定できないためマージできません'
const MERGE_BLOCKED_BRANCH_NOT_CHECKED_OUT = 'この作業フォルダは Task.branch とは別のブランチを checkout しているためマージできません'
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
  mode: FinishMode
}

export interface FinishService {
  preview(target: FinishTarget): Promise<FinishPreview>
  /** `expectedHead` が Task.branch の先頭と一致するときだけ、mode に応じて PR 作成か base へのマージを行う */
  finish(target: FinishTarget & { title: string; description: string; expectedHead: string }): Promise<FinishResponse>
}

function sanitizeText(text: string, maxLength: number): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, maxLength)
}

export function createFinishService(): FinishService {
  // 同一タスクの二重実行（push と PR 作成の重複）を防ぐ。プロセス内の Set で足りる（サーバは単一プロセス）
  const inFlightTaskIds = new Set<string>()
  // finish の要求は mode を運ばないので、最後に画面へ見せた内容を覚えて、違うことを実行しないようにする
  const previewedPlans = new Map<string, string>()
  // merge は base の先頭も含める。確認した diff と違う親の上にはマージしない
  const planKey = (mode: FinishMode, base: string, baseSha = ''): string => `${mode}:${base}:${baseSha}`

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

  /** 画面で確認した内容と違う操作になるときは、プレビューの取り直しを求める */
  function assertSamePlan(taskId: string, plan: string, isPreviewRequired: boolean): void {
    const previewed = previewedPlans.get(taskId)
    if (previewed === undefined && !isPreviewRequired) return
    if (previewed !== plan) throw new FinishError('head_mismatch')
  }

  async function mergeIntoBase(input: { taskId: string; worktreePath: string; branch: string; head: string }): Promise<FinishResponse> {
    const { taskId, worktreePath, branch, head } = input
    const base = await resolveBase(worktreePath)
    if (base === undefined || base.branch === branch) throw new FinishError('merge_blocked', MERGE_BLOCKED_NO_BASE)
    // base への push は取り消せないので、merge のプレビューを見ていない要求（サーバ再起動後を含む）は通さない
    const baseSha = await readLocalBase(worktreePath, base.branch)
    assertSamePlan(taskId, planKey('merge', base.branch, baseSha), true)
    if (baseSha === undefined) throw new FinishError('merge_blocked', MERGE_BLOCKED_REASONS.noLocalBase)
    const inspection = await inspectMerge(worktreePath, base.branch, baseSha, head)
    if (!inspection.isMergeable) throw new FinishError('merge_blocked', inspection.reason)
    const outcome = await mergeAndPush({ cwd: worktreePath, branch, base: base.branch, baseSha, headSha: head, treeSha: inspection.treeSha })
    if (!outcome.isMerged) throw new FinishError(outcome.failure)
    const { mergedSha, isLocalBaseUpdated } = outcome
    return { mode: 'merge', mergedSha, baseBranch: base.branch, isLocalBaseUpdated }
  }

  async function createPullRequest(
    input: { taskId: string; worktreePath: string; branch: string; head: string; title: string; description: string },
  ): Promise<FinishResponse> {
    const { taskId, worktreePath, branch, head, title, description } = input
    // push してから PR を作れないと半端な状態が残るので、先に gh を確認する（push だけの縮退はしない）
    if ((await checkGh(worktreePath)) !== undefined) throw new FinishError('cannot_create_pr')
    const base = await resolveBase(worktreePath)
    if (base === undefined) throw new FinishError('cannot_create_pr')
    if (base.branch === branch) throw new FinishError('invalid_branch')
    assertSamePlan(taskId, planKey('pr', base.branch), false)

    if (!(await pushBranch(worktreePath, head, branch))) throw new FinishError('push_failed')

    const prTitle = sanitizeText(title, MAX_PR_TITLE_LENGTH) || branch
    const prBody = sanitizeText(description, MAX_PR_BODY_LENGTH)
    const created = await runGh(
      ['pr', 'create', '--base', base.branch, '--head', branch, `--title=${prTitle}`, `--body=${prBody}`],
      worktreePath,
    )
    const prUrl = created.stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '').pop()
    if (!created.isOk || prUrl === undefined || !PR_URL_PATTERN.test(prUrl)) throw new FinishError('pr_failed')
    return { mode: 'pr', prUrl }
  }

  return {
    async preview({ taskId, worktreePath, branch, mode }) {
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
      // merge モードはローカルの base へ積むので、差分もローカルの base と比べる。表示・判定・記録には同じ SHA を使う
      const baseSha = base !== undefined && mode === 'merge' ? await readLocalBase(worktreePath, base.branch) : undefined
      if (base !== undefined && baseSha !== undefined) base.compareRef = baseSha
      if (base !== undefined && headSha !== '') {
        const count = Number(await readGit(['rev-list', '--count', `${base.compareRef}..${headSha}`, '--'], worktreePath))
        commitCount = Number.isInteger(count) && count >= 0 ? count : 0
        diffStat = ((await readGit(['diff', '--stat', `${base.compareRef}...${headSha}`, '--'], worktreePath)) ?? '').slice(0, MAX_DIFF_STAT_LENGTH)
      }
      if (blockedReason === undefined && headSha === '') blockedReason = 'ブランチの状態を読み取れません'
      if (blockedReason === undefined && !(await isCheckedOut(worktreePath, branch))) {
        blockedReason = mode === 'merge' ? MERGE_BLOCKED_BRANCH_NOT_CHECKED_OUT : BLOCKED_BRANCH_NOT_CHECKED_OUT
      }
      if (blockedReason === undefined && (base === undefined || base.branch === branch)) {
        blockedReason = mode === 'merge' ? MERGE_BLOCKED_NO_BASE : BLOCKED_NO_BASE
      }
      if (blockedReason === undefined && base !== undefined) {
        if (mode === 'merge' && baseSha === undefined) {
          blockedReason = MERGE_BLOCKED_REASONS.noLocalBase
        } else if (mode === 'merge' && baseSha !== undefined) {
          const inspection = await inspectMerge(worktreePath, base.branch, baseSha, headSha)
          if (!inspection.isMergeable) blockedReason = inspection.reason
        } else {
          blockedReason = commitCount === 0 ? BLOCKED_NO_COMMITS : await checkGh(worktreePath)
        }
      }
      const baseBranch = base?.branch ?? FALLBACK_BASE_BRANCH
      previewedPlans.set(taskId, planKey(mode, baseBranch, baseSha))
      return {
        mode,
        branch,
        baseBranch,
        commitCount,
        diffStat,
        headSha: headSha === '' ? 'unknown' : headSha,
        canCreatePr: blockedReason === undefined,
        ...(blockedReason === undefined ? {} : { blockedReason }),
      }
    },

    async finish({ taskId, worktreePath, branch, mode, title, description, expectedHead }) {
      assertPushableBranch(branch)
      if (inFlightTaskIds.has(taskId)) throw new FinishError('busy')
      inFlightTaskIds.add(taskId)
      try {
        await assertCheckedOut(worktreePath, branch)
        const head = await readBranchHead(worktreePath, branch)
        if (head !== expectedHead) throw new FinishError('head_mismatch')
        const response = mode === 'merge'
          ? await mergeIntoBase({ taskId, worktreePath, branch, head })
          : await createPullRequest({ taskId, worktreePath, branch, head, title, description })
        previewedPlans.delete(taskId)
        return response
      } finally {
        inFlightTaskIds.delete(taskId)
      }
    },
  }
}

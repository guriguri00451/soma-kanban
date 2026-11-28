import fs from 'node:fs/promises'
import path from 'node:path'
import { INTEGRATION_BRANCH_PREFIX, integrationBranchName, isValidWorkName } from '@soma-kanban/shared'
import { GitError, runGit } from './exec.js'
import { worktreeBaseDir } from './worktree.js'

/**
 * 統合まわりで実行を許す git のサブコマンド。push / fetch / checkout / reset などは載せない。
 * main への merge・push を「呼ばない」ではなく「呼べない」にするため、実行の入口で弾く
 */
const ALLOWED_SUBCOMMANDS: ReadonlySet<string> = new Set(['merge', 'worktree', 'rev-parse', 'diff', 'show-ref'])

export function assertAllowedIntegrationGit(args: readonly string[]): void {
  const subcommand = args[0]
  if (subcommand === undefined || !ALLOWED_SUBCOMMANDS.has(subcommand)) {
    throw new RangeError(`統合では git ${subcommand ?? ''} を実行できません`)
  }
}

/** 統合先は `orch/<作業名>` だけ。main などの保護ブランチ・任意のブランチへは merge しない */
export function assertIntegrationBranch(branch: string): void {
  const workName = branch.startsWith(INTEGRATION_BRANCH_PREFIX) ? branch.slice(INTEGRATION_BRANCH_PREFIX.length) : undefined
  if (workName === undefined || !isValidWorkName(workName)) {
    throw new RangeError(`統合先は ${INTEGRATION_BRANCH_PREFIX}<作業名> のブランチだけです: ${branch}`)
  }
}

function runIntegrationGit(args: string[], cwd: string): Promise<string> {
  assertAllowedIntegrationGit(args)
  return runGit(args, cwd)
}

export interface IntegrationSource {
  childId: string
  branch: string
}

export type IntegrationOutcome =
  | { childId: string; result: 'merged' }
  | { childId: string; result: 'conflict' | 'skipped'; reason: string }

export interface IntegrationService {
  /**
   * 子のブランチを `orch/<workName>` へ順にマージする。
   * ユーザーの作業ツリーを汚さないよう、統合ブランチ専用の worktree の中でだけ merge する。
   * 衝突は推測で直さず、merge を中止して conflict として返す（解決は人間が決める）
   */
  merge(input: { projectPath: string; projectName: string; workName: string; baseRef: string; sources: IntegrationSource[] }): Promise<{ branch: string; outcomes: IntegrationOutcome[] }>
}

async function pathExists(target: string): Promise<boolean> {
  return fs.lstat(target).then(() => true, () => false)
}

async function branchExists(projectPath: string, branch: string): Promise<boolean> {
  return runIntegrationGit(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], projectPath).then(() => true, () => false)
}

async function ensureIntegrationWorktree(projectPath: string, projectName: string, branch: string, baseRef: string): Promise<string> {
  const worktreePath = path.join(worktreeBaseDir(projectPath, projectName), branch.replace(/\//g, '-'))
  if (await pathExists(worktreePath)) {
    // 既存の worktree が別のブランチなら、そこへ merge すると意図しないブランチを汚す
    const current = (await runIntegrationGit(['rev-parse', '--abbrev-ref', 'HEAD'], worktreePath)).trim()
    if (current !== branch) throw new RangeError(`統合用 worktree のブランチが想定と違います: ${current}`)
    return worktreePath
  }
  await fs.mkdir(path.dirname(worktreePath), { recursive: true })
  const args = (await branchExists(projectPath, branch))
    ? ['worktree', 'add', '--', worktreePath, branch]
    : ['worktree', 'add', '-b', branch, '--', worktreePath, baseRef]
  await runIntegrationGit(args, projectPath)
  return worktreePath
}

// git の出力にはパスが入りうるので、利用者向けには固定文言だけ返す
const NON_CONFLICT_FAILURE_REASON = '衝突以外の理由でマージに失敗したためスキップしました（hook の失敗や統合用 worktree の未コミット変更など）'

function hasMergeHead(worktreePath: string): Promise<boolean> {
  return runIntegrationGit(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], worktreePath).then(() => true, () => false)
}

async function conflictedFiles(worktreePath: string): Promise<string[]> {
  const out = await runIntegrationGit(['diff', '--name-only', '--diff-filter=U'], worktreePath)
  return out.split('\n').map((line) => line.trim()).filter((line) => line !== '')
}

export function createIntegrationService(): IntegrationService {
  // 同じ統合ブランチへの merge は worktree を共有するので、直列にする
  const queues = new Map<string, Promise<unknown>>()

  async function run(input: Parameters<IntegrationService['merge']>[0]): Promise<{ branch: string; outcomes: IntegrationOutcome[] }> {
    const branch = integrationBranchName(input.workName)
    assertIntegrationBranch(branch)
    const worktreePath = await ensureIntegrationWorktree(input.projectPath, input.projectName, branch, input.baseRef)
    const outcomes: IntegrationOutcome[] = []
    for (const source of input.sources) {
      if (source.branch.startsWith('-')) {
        outcomes.push({ childId: source.childId, result: 'skipped', reason: 'ブランチ名が不正です' })
        continue
      }
      try {
        await runIntegrationGit(['merge', '--no-ff', '--no-edit', source.branch], worktreePath)
        outcomes.push({ childId: source.childId, result: 'merged' })
      } catch (error) {
        if (!(error instanceof GitError)) throw error
        const files = await conflictedFiles(worktreePath)
        const isMergeInProgress = await hasMergeHead(worktreePath)
        // 衝突でない失敗（pre-merge-commit hook・汚れた worktree など）も、途中状態を残すと次の merge が全て失敗する。
        // 全体を投げると先にマージ済みの子の結果が失われるので、この子だけ skipped にして続ける
        if (isMergeInProgress) await runIntegrationGit(['merge', '--abort'], worktreePath)
        if (files.length === 0) {
          outcomes.push({ childId: source.childId, result: 'skipped', reason: NON_CONFLICT_FAILURE_REASON })
          continue
        }
        outcomes.push({ childId: source.childId, result: 'conflict', reason: `衝突したファイル: ${files.slice(0, 10).join(', ')}` })
      }
    }
    return { branch, outcomes }
  }

  return {
    merge(input) {
      const key = `${input.projectPath}\0${input.workName}`
      const previous = queues.get(key) ?? Promise.resolve()
      const next = previous.then(() => run(input), () => run(input))
      queues.set(key, next.catch(() => undefined))
      return next
    },
  }
}

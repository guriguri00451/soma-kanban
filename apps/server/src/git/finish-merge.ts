import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runCommand, type CommandResult } from './finish-command.js'

/**
 * merge モードの完了処理（base へ --no-ff マージして push）。
 * ユーザーの作業を失わせないための約束:
 * - merge は一時ディレクトリの detached worktree でだけ行い、ユーザーの作業ツリーには触れない
 * - ローカルの base は push が成功した後にだけ、期待値つきの update-ref で進める（失敗時に戻す操作が要らない）
 * - force push・reset・rebase はしない
 */

export const MERGE_BLOCKED_REASONS = {
  noLocalBase: 'ローカルに基準ブランチが無いためマージできません',
  baseInUse: '基準ブランチがどこかの作業フォルダで使われているためマージできません（別のブランチに切り替えてください）',
  noCommits: '基準ブランチからのコミットが無いためマージできません',
  remoteUnreadable: 'リモートの基準ブランチを確認できないためマージできません',
  outOfSync: '基準ブランチがリモートと一致しないためマージできません（fast-forward できるようにローカルとリモートを揃えてください）',
} as const

export type MergeFailure = 'merge_conflict' | 'merge_failed' | 'push_failed'

export type MergeInspection = { isMergeable: true; baseSha: string } | { isMergeable: false; reason: string }
export type MergeOutcome = { isMerged: true; mergedSha: string } | { isMerged: false; failure: MergeFailure }

const COMMIT_SHA_PATTERN = /^[0-9a-f]{40,64}$/
const TEMP_DIR_PREFIX = 'soma-finish-merge-'

const git = (cwd: string, args: string[]): Promise<CommandResult> => runCommand('git', args, cwd)

async function revParse(cwd: string, revision: string): Promise<string | undefined> {
  const result = await git(cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', revision])
  const sha = result.stdout.trim()
  return result.isOk && COMMIT_SHA_PATTERN.test(sha) ? sha : undefined
}

async function readRemoteTip(cwd: string, base: string): Promise<{ isReadable: boolean; sha?: string }> {
  const ref = `refs/heads/${base}`
  const result = await git(cwd, ['ls-remote', '--', 'origin', ref])
  if (!result.isOk) return { isReadable: false }
  // ls-remote のパターンは末尾一致なので、ref 名の完全一致で選ぶ
  const line = result.stdout.split('\n').map((entry) => entry.split('\t')).find(([, name]) => name === ref)
  return { isReadable: true, sha: line?.[0] }
}

/** rebase / bisect 中の worktree は HEAD が detached になり `worktree list` に出ないので、状態ファイルを直接読む */
async function isHeldByOperation(cwd: string, base: string): Promise<boolean> {
  const result = await git(cwd, ['rev-parse', '--git-common-dir'])
  if (!result.isOk) return true
  const commonDir = path.resolve(cwd, result.stdout.trim())
  const linked = await fs.readdir(path.join(commonDir, 'worktrees')).catch(() => [])
  const gitDirs = [commonDir, ...linked.map((name) => path.join(commonDir, 'worktrees', name))]
  const stateFiles = ['rebase-merge/head-name', 'rebase-apply/head-name', 'BISECT_START']
  const contents = await Promise.all(
    gitDirs.flatMap((dir) => stateFiles.map((file) => fs.readFile(path.join(dir, file), 'utf8').catch(() => ''))),
  )
  return contents.some((content) => content.trim() === base || content.trim() === `refs/heads/${base}`)
}

async function isBaseInUse(cwd: string, base: string): Promise<boolean> {
  const result = await git(cwd, ['worktree', 'list', '--porcelain'])
  // 確認できないときは「使用中」に倒す
  if (!result.isOk) return true
  if (result.stdout.split('\n').includes(`branch refs/heads/${base}`)) return true
  return isHeldByOperation(cwd, base)
}

/** 何も変更せずに、いまマージできるかを調べる */
export async function inspectMerge(cwd: string, base: string, headSha: string): Promise<MergeInspection> {
  const blocked = (reason: string): MergeInspection => ({ isMergeable: false, reason })
  const baseSha = await revParse(cwd, `refs/heads/${base}^{commit}`)
  if (baseSha === undefined) return blocked(MERGE_BLOCKED_REASONS.noLocalBase)
  if (await isBaseInUse(cwd, base)) return blocked(MERGE_BLOCKED_REASONS.baseInUse)
  const count = await git(cwd, ['rev-list', '--count', `${baseSha}..${headSha}`, '--'])
  if (!count.isOk || Number(count.stdout.trim()) === 0) return blocked(MERGE_BLOCKED_REASONS.noCommits)
  const remote = await readRemoteTip(cwd, base)
  if (!remote.isReadable) return blocked(MERGE_BLOCKED_REASONS.remoteUnreadable)
  // ローカルが先行していると未 push のコミットまで公開し、遅れ・分岐していると push が fast-forward にならない
  if (remote.sha !== baseSha) return blocked(MERGE_BLOCKED_REASONS.outOfSync)
  return { isMergeable: true, baseSha }
}

async function mergeIn(tempPath: string, input: MergeInput): Promise<MergeOutcome> {
  const message = `Merge branch '${input.branch}' into ${input.base}`
  const merged = await git(tempPath, ['merge', '--no-ff', '--no-edit', '-m', message, input.headSha])
  if (!merged.isOk) {
    const unmerged = await git(tempPath, ['diff', '--name-only', '--diff-filter=U'])
    return { isMerged: false, failure: unmerged.stdout.trim() === '' ? 'merge_failed' : 'merge_conflict' }
  }
  const mergedSha = await revParse(tempPath, 'HEAD^{commit}')
  // hook がコミットを足すなどして、確認した2つ以外のものができていたら公開しない
  const isExpected =
    mergedSha !== undefined &&
    (await revParse(tempPath, `${mergedSha}^1`)) === input.baseSha &&
    (await revParse(tempPath, `${mergedSha}^2`)) === input.headSha
  return isExpected ? { isMerged: true, mergedSha } : { isMerged: false, failure: 'merge_failed' }
}

/** 一時 worktree の中で merge する。MERGE_HEAD も一時 worktree の git ディレクトリごと消える */
async function mergeInTempWorktree(input: MergeInput): Promise<MergeOutcome> {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), TEMP_DIR_PREFIX))
  const tempPath = path.join(tempRoot, 'worktree')
  try {
    const added = await git(input.cwd, ['worktree', 'add', '--detach', '--', tempPath, input.baseSha])
    if (!added.isOk) return { isMerged: false, failure: 'merge_failed' }
    return await mergeIn(tempPath, input)
  } finally {
    // --force はこの関数が作った一時 worktree にだけ使う（衝突した状態のままでも消すため）
    await git(input.cwd, ['worktree', 'remove', '--force', '--', tempPath])
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => console.warn('[finish] could not remove a temporary merge directory'))
  }
}

async function advanceLocalBase(input: MergeInput, mergedSha: string): Promise<void> {
  // merge 中に base が checkout されたら、作業ツリーと食い違わせないために進めない
  const isSkipped =
    (await isBaseInUse(input.cwd, input.base)) ||
    !(await git(input.cwd, ['update-ref', `refs/heads/${input.base}`, mergedSha, input.baseSha])).isOk
  // push は済んでいるので失敗にはしない。ユーザーは通常の pull で追いつける
  if (isSkipped) console.warn('[finish] pushed the merge but left the local base branch unchanged')
}

export interface MergeInput {
  cwd: string
  branch: string
  base: string
  baseSha: string
  headSha: string
}

export async function mergeAndPush(input: MergeInput): Promise<MergeOutcome> {
  const outcome = await mergeInTempWorktree(input)
  if (!outcome.isMerged) return outcome
  const pushed = await git(input.cwd, ['push', 'origin', `${outcome.mergedSha}:refs/heads/${input.base}`])
  // 応答だけが失われた（タイムアウトなど）場合は、リモートに届いていれば成功とする
  if (!pushed.isOk && (await readRemoteTip(input.cwd, input.base)).sha !== outcome.mergedSha) {
    return { isMerged: false, failure: 'push_failed' }
  }
  await advanceLocalBase(input, outcome.mergedSha)
  return outcome
}

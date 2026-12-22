import fs from 'node:fs/promises'
import path from 'node:path'
import { runCommand, type CommandResult } from './finish-command.js'

/**
 * merge モードの完了処理（base へのマージコミットを作って push）。
 * ユーザーの作業を失わせないための約束:
 * - merge-tree と commit-tree でオブジェクトだけを作る。作業ツリーも一時 worktree も使わない
 * - リポジトリの hook は動かさない（作業ブランチ側のファイルが hook としてサーバ権限で実行されうるため）
 * - ローカルの base は push が成功した後にだけ、どこにも使われていないときに期待値つきの update-ref で進める
 * - force push・reset・rebase はしない
 */

export const MERGE_BLOCKED_REASONS = {
  noLocalBase: 'ローカルに基準ブランチが無いためマージできません',
  noCommits: '基準ブランチからのコミットが無いためマージできません',
  remoteUnreadable: 'リモートの基準ブランチを確認できないためマージできません',
  outOfSync: '基準ブランチがリモートと一致しないためマージできません（fast-forward できるようにローカルとリモートを揃えてください）',
  conflict: 'マージが衝突するためマージできません。作業ブランチに基準ブランチを取り込んで解消してください',
  unmergeable: 'マージできるか確認できないためマージできません（git 2.43 以上が必要です。共通の履歴が無いブランチもマージできません）',
} as const

export type MergeFailure = 'merge_failed' | 'push_failed'

export type MergeInspection = { isMergeable: true; treeSha: string } | { isMergeable: false; reason: string }
export type MergeOutcome =
  | { isMerged: true; mergedSha: string; isLocalBaseUpdated: boolean }
  | { isMerged: false; failure: MergeFailure }

const COMMIT_SHA_PATTERN = /^[0-9a-f]{40,64}$/
const MERGE_TREE_CONFLICT_EXIT_CODE = 1
const CONFIG_NOT_FOUND_EXIT_CODE = 1

// fsmonitor も設定でコマンドを起動できるので、hook と同じく止める
const git = (cwd: string, args: string[]): Promise<CommandResult> =>
  runCommand('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], cwd)

/**
 * git 2.54 以降の設定ベースの hook（`hook.<name>.command`）は core.hooksPath では止まらず、--no-verify でも
 * reference-transaction は動くので、名前ごとに無効化する。無効化できると言い切れないときは undefined（呼び出し側は何もしない）
 */
async function disableConfiguredHooks(cwd: string): Promise<string[] | undefined> {
  const result = await git(cwd, ['config', '-z', '--name-only', '--get-regexp', '^hook\\.'])
  if (!result.isOk) return result.exitCode === CONFIG_NOT_FOUND_EXIT_CODE ? [] : undefined
  const names = result.stdout
    .split('\0')
    .filter((key) => key.indexOf('.') !== key.lastIndexOf('.'))
    .map((key) => key.slice(key.indexOf('.') + 1, key.lastIndexOf('.')))
  // `-c key=value` は最初の `=` で切れるため、`=` を含む名前は指定できない
  if (names.some((name) => name.includes('='))) return undefined
  return [...new Set(names)].flatMap((name) => ['-c', `hook.${name}.enabled=false`])
}

/** hook が動きうるコマンド（push / update-ref）はこれを通す */
async function gitWithoutHooks(cwd: string, args: string[]): Promise<boolean> {
  const overrides = await disableConfiguredHooks(cwd)
  return overrides !== undefined && (await git(cwd, [...overrides, ...args])).isOk
}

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

export async function readLocalBase(cwd: string, base: string): Promise<string | undefined> {
  return revParse(cwd, `refs/heads/${base}^{commit}`)
}

/** ref も作業ツリーも変えずに、いまマージできるかを調べる。マージ結果の tree も作る */
export async function inspectMerge(cwd: string, base: string, baseSha: string, headSha: string): Promise<MergeInspection> {
  const blocked = (reason: string): MergeInspection => ({ isMergeable: false, reason })
  const count = await git(cwd, ['rev-list', '--count', `${baseSha}..${headSha}`, '--'])
  if (!count.isOk || Number(count.stdout.trim()) === 0) return blocked(MERGE_BLOCKED_REASONS.noCommits)
  const remote = await readRemoteTip(cwd, base)
  if (!remote.isReadable) return blocked(MERGE_BLOCKED_REASONS.remoteUnreadable)
  // ローカルが先行していると未 push のコミットまで公開し、遅れ・分岐していると push が fast-forward にならない
  if (remote.sha !== baseSha) return blocked(MERGE_BLOCKED_REASONS.outOfSync)
  // 指定しないと属性を作業ツリーから読み、未追跡の .gitattributes で衝突が消えたり merge driver が動いたりする。
  // 使えない git（2.43 より前）は失敗するので、下の判定で何もせずに止まる
  const merged = await git(cwd, [`--attr-source=${baseSha}`, 'merge-tree', '--write-tree', '--no-messages', baseSha, headSha])
  const treeSha = merged.stdout.split('\n')[0] ?? ''
  // 古い git は tree を出さずに失敗する。終了コードだけで「衝突なし」「衝突」と判断しない
  if (!COMMIT_SHA_PATTERN.test(treeSha)) return blocked(MERGE_BLOCKED_REASONS.unmergeable)
  if (merged.exitCode === MERGE_TREE_CONFLICT_EXIT_CODE) return blocked(MERGE_BLOCKED_REASONS.conflict)
  return merged.isOk ? { isMergeable: true, treeSha } : blocked(MERGE_BLOCKED_REASONS.unmergeable)
}

/** 使用中の base を進めると、その作業ツリーが逆向きの差分を持ったように見えるので触らない */
async function advanceLocalBase(input: MergeInput, mergedSha: string): Promise<boolean> {
  if (await isBaseInUse(input.cwd, input.base)) return false
  return gitWithoutHooks(input.cwd, ['update-ref', `refs/heads/${input.base}`, mergedSha, input.baseSha])
}

export interface MergeInput {
  cwd: string
  branch: string
  base: string
  baseSha: string
  headSha: string
  /** inspectMerge が作ったマージ結果の tree */
  treeSha: string
}

export async function mergeAndPush(input: MergeInput): Promise<MergeOutcome> {
  const message = `Merge branch '${input.branch}' into ${input.base}`
  const committed = await git(input.cwd, ['commit-tree', input.treeSha, '-p', input.baseSha, '-p', input.headSha, '-m', message])
  const mergedSha = committed.stdout.trim()
  if (!committed.isOk || !COMMIT_SHA_PATTERN.test(mergedSha)) return { isMerged: false, failure: 'merge_failed' }
  const isPushed = await gitWithoutHooks(input.cwd, [
    // 利用者の設定（push.followTags など）で、確認したマージ以外のもの（タグ・submodule）を送らない
    'push', '--no-verify', '--no-follow-tags', '--recurse-submodules=no', 'origin', `${mergedSha}:refs/heads/${input.base}`,
  ])
  // 応答だけが失われた（タイムアウトなど）場合は、リモートに届いていれば成功とする
  if (!isPushed && (await readRemoteTip(input.cwd, input.base)).sha !== mergedSha) {
    return { isMerged: false, failure: 'push_failed' }
  }
  return { isMerged: true, mergedSha, isLocalBaseUpdated: await advanceLocalBase(input, mergedSha) }
}

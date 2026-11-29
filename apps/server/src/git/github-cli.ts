import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isValidBranchName, type GithubIssueRef } from '@soma-kanban/shared'
import { GhError, runGh, type GhRunner } from './gh.js'
import { runGit, type GitRunner } from './exec.js'

export interface GithubRepoRef {
  owner: string
  repo: string
}

export interface GithubIssue {
  number: number
  title: string
  body: string
  url: string
}

export interface MediaBlob {
  /** ブランチ内のファイル名（呼び出し側が用意した安全な名前） */
  name: string
  content: Buffer
}

export interface PublishedMedia {
  commit: string
  /** 画面や PR 本文から参照できる、コミット固定の URL（ファイル名 → URL） */
  urls: Map<string, string>
}

export interface GithubCli {
  currentRepo(cwd: string): Promise<GithubRepoRef>
  defaultBranch(cwd: string): Promise<string>
  ensureLabels(cwd: string, labels: readonly string[]): Promise<void>
  createIssue(cwd: string, input: { title: string; body: string; labels: readonly string[] }): Promise<{ number: number; url: string }>
  viewIssue(cwd: string, ref: GithubIssueRef): Promise<GithubIssue>
  pushBranch(cwd: string, branch: string): Promise<void>
  findOpenPr(cwd: string, branch: string): Promise<string | undefined>
  /** 画像などを、作業ブランチとも base とも別の専用ブランチに 1 コミットで置く */
  publishMedia(cwd: string, input: { taskId: string; blobs: readonly MediaBlob[] }): Promise<PublishedMedia>
  createPr(cwd: string, input: { base: string; head: string; title: string; body: string; labels: readonly string[] }): Promise<string>
}

export const MEDIA_BRANCH_PREFIX = 'soma-kanban-media/'
const MEDIA_COMMIT_AUTHOR = { name: 'soma-kanban', email: 'soma-kanban@users.noreply.github.com' }
const REMOTE_NAME = 'origin'
const TASK_ID_PREFIX_LENGTH = 8
const GITHUB_URL_PATTERN = /https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/(issues|pull)\/(\d+)/

export function mediaBranchName(taskId: string): string {
  return `${MEDIA_BRANCH_PREFIX}${taskId.slice(0, TASK_ID_PREFIX_LENGTH)}`
}

function lastUrl(output: string, kind: 'issues' | 'pull'): { url: string; number: number } {
  // gh は成功時に URL だけを出すが、案内文が前に付く版もあるため、該当する URL を後ろから探す
  const lines = output.split('\n').reverse()
  for (const line of lines) {
    const match = GITHUB_URL_PATTERN.exec(line)
    if (match && match[1] === kind) return { url: match[0], number: Number(match[2]) }
  }
  throw new GhError('failed', `gh の出力から ${kind === 'issues' ? 'Issue' : 'PR'} の URL を読み取れませんでした`, output, [])
}

/**
 * gh / git の実行は引数で受ける（テストで差し替えるため）。
 * 値を取るフラグは `--flag=value` の形で渡し、`-` で始まる題名や本文がフラグとして解釈されないようにする。
 */
export function createGithubCli(deps: { gh?: GhRunner; git?: GitRunner } = {}): GithubCli {
  const gh = deps.gh ?? runGh
  const git = deps.git ?? runGit

  const labelFlags = (labels: readonly string[]) => labels.map((label) => `--label=${label}`)

  async function currentRepo(cwd: string): Promise<GithubRepoRef> {
    const out = await gh(['repo', 'view', '--json=nameWithOwner', '--jq=.nameWithOwner'], cwd)
    const [owner, repo] = out.trim().split('/')
    if (!owner || !repo) throw new GhError('failed', 'リポジトリ名を取得できませんでした', out, ['repo', 'view'])
    return { owner, repo }
  }

  return {
    currentRepo,

    async defaultBranch(cwd) {
      const out = await gh(['repo', 'view', '--json=defaultBranchRef', '--jq=.defaultBranchRef.name'], cwd)
      const name = out.trim()
      if (!isValidBranchName(name)) throw new GhError('failed', '既定ブランチを取得できませんでした', out, ['repo', 'view'])
      return name
    },

    async ensureLabels(cwd, labels) {
      if (labels.length === 0) return
      const existing = JSON.parse(await gh(['label', 'list', '--json=name', '--limit=200'], cwd)) as Array<{ name: string }>
      const known = new Set(existing.map((entry) => entry.name.toLowerCase()))
      for (const label of labels) {
        if (known.has(label.toLowerCase())) continue
        await gh(['label', 'create', '--', label], cwd)
        known.add(label.toLowerCase())
      }
    },

    async createIssue(cwd, input) {
      const out = await gh(['issue', 'create', `--title=${input.title}`, `--body=${input.body}`, ...labelFlags(input.labels)], cwd)
      return lastUrl(out, 'issues')
    },

    async viewIssue(cwd, ref) {
      const out = await gh(['issue', 'view', String(ref.number), `--repo=${ref.owner}/${ref.repo}`, '--json=number,title,body,url'], cwd)
      const parsed = JSON.parse(out) as Partial<GithubIssue>
      if (typeof parsed.number !== 'number' || typeof parsed.title !== 'string' || typeof parsed.url !== 'string') {
        throw new GhError('failed', 'Issue の取得結果を読み取れませんでした', out, ['issue', 'view'])
      }
      return { number: parsed.number, title: parsed.title, body: parsed.body ?? '', url: parsed.url }
    },

    async pushBranch(cwd, branch) {
      if (!isValidBranchName(branch)) throw new RangeError(`push できないブランチ名です: ${branch}`)
      // 明示の refspec で、現在チェックアウト中のブランチや push.default に左右されないようにする
      await git(['push', REMOTE_NAME, `refs/heads/${branch}:refs/heads/${branch}`], cwd)
    },

    async findOpenPr(cwd, branch) {
      const out = await gh(['pr', 'list', `--head=${branch}`, '--state=open', '--json=url', '--limit=1'], cwd)
      const [first] = JSON.parse(out) as Array<{ url?: string }>
      return typeof first?.url === 'string' ? first.url : undefined
    },

    async publishMedia(cwd, input) {
      const repo = await currentRepo(cwd)
      const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'soma-media-'))
      try {
        // 作業ツリー・本物の index を触らないため、一時 index で tree を組み立てる
        const env = { GIT_INDEX_FILE: path.join(scratch, 'index') }
        for (const blob of input.blobs) {
          const sha = (await git(['hash-object', '-w', '--stdin'], cwd, { input: blob.content })).trim()
          await git(['update-index', '--add', `--cacheinfo=100644,${sha},${input.taskId}/${blob.name}`], cwd, { env })
        }
        const tree = (await git(['write-tree'], cwd, { env })).trim()
        const identity = {
          GIT_AUTHOR_NAME: MEDIA_COMMIT_AUTHOR.name, GIT_AUTHOR_EMAIL: MEDIA_COMMIT_AUTHOR.email,
          GIT_COMMITTER_NAME: MEDIA_COMMIT_AUTHOR.name, GIT_COMMITTER_EMAIL: MEDIA_COMMIT_AUTHOR.email,
        }
        const commit = (await git(['commit-tree', tree, '-m', `media for task ${input.taskId}`], cwd, { env: identity })).trim()
        // このブランチは本ツールだけが書く。再実行で同じ名前に置き直せるよう、ここだけ強制上書きにする
        await git(['push', REMOTE_NAME, `+${commit}:refs/heads/${mediaBranchName(input.taskId)}`], cwd)
        const urls = new Map(input.blobs.map((blob) => [
          blob.name,
          `https://github.com/${repo.owner}/${repo.repo}/blob/${commit}/${input.taskId}/${encodeURIComponent(blob.name)}?raw=true`,
        ]))
        return { commit, urls }
      } finally {
        await fs.rm(scratch, { recursive: true, force: true })
      }
    },

    async createPr(cwd, input) {
      const out = await gh([
        'pr', 'create', `--base=${input.base}`, `--head=${input.head}`, `--title=${input.title}`, `--body=${input.body}`,
        ...labelFlags(input.labels),
      ], cwd)
      return lastUrl(out, 'pull').url
    },
  }
}

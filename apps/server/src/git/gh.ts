import { execFile } from 'node:child_process'
import { redactPaths, type GitRunner } from './exec.js'

// push / clone を含まない操作でもネットワークを使うため、git より長く待つ
export const GH_TIMEOUT_MS = 60_000

export type GhFailureKind = 'not_installed' | 'not_authenticated' | 'failed'

export class GhError extends Error {
  readonly kind: GhFailureKind
  readonly stderr: string
  readonly args: string[]
  constructor(kind: GhFailureKind, message: string, stderr: string, args: string[]) {
    super(message)
    this.name = 'GhError'
    this.kind = kind
    this.stderr = stderr
    this.args = args
  }
}

/** `gh` の実行を差し替えるための型（git の `GitRunner` と同じ形） */
export type GhRunner = GitRunner

const NOT_AUTHENTICATED_PATTERN = /gh auth login|not logged in|GH_TOKEN|GITHUB_TOKEN|HTTP 401|bad credentials/i

/**
 * シェルを経由せず gh を実行する。認証はローカルの `gh` のログイン状態に任せ、
 * このアプリはトークンを保存も受け渡しもしない。対話プロンプトは無効にして、待ちで固まらないようにする。
 */
export const runGh: GhRunner = (args, cwd, options = {}) => {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'gh',
      args,
      {
        cwd, timeout: GH_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_SPINNER_DISABLED: '1', NO_COLOR: '1', ...options.env },
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout)
        const text = String(stderr)
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return reject(new GhError('not_installed', 'gh が見つかりません', text, args))
        }
        const kind: GhFailureKind = NOT_AUTHENTICATED_PATTERN.test(text) ? 'not_authenticated' : 'failed'
        reject(new GhError(kind, `gh ${args[0]} が失敗しました: ${text.trim() || error.message}`, text, args))
      },
    )
    if (options.input !== undefined) child.stdin?.end(options.input)
  })
}

const MAX_MESSAGE_LENGTH = 300

/** カード上にそのまま出せる 1 行の文言。stderr の先頭行だけを使い、絶対パスは伏せる */
export function describeGithubFailure(error: unknown): string {
  if (error instanceof GhError) {
    if (error.kind === 'not_installed') return 'gh CLI が見つかりません。インストールしてください（brew install gh）'
    if (error.kind === 'not_authenticated') return 'gh にログインしていません。ターミナルで gh auth login を実行してください'
  }
  const source = error instanceof GhError || (error instanceof Error && 'stderr' in error)
    ? String((error as { stderr: unknown }).stderr).trim() || (error as Error).message
    : error instanceof Error ? error.message : String(error)
  const firstLine = source.split('\n').find((line) => line.trim() !== '') ?? 'unknown error'
  return redactPaths(firstLine).slice(0, MAX_MESSAGE_LENGTH)
}

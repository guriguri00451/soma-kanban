import { execFile } from 'node:child_process'

export const GIT_TIMEOUT_MS = 30_000

export class GitError extends Error {
  readonly stderr: string
  readonly args: string[]
  constructor(message: string, stderr: string, args: string[]) {
    super(message)
    this.name = 'GitError'
    this.stderr = stderr
    this.args = args
  }
}

export interface RunOptions {
  /** 既定の環境変数に足す（GIT_INDEX_FILE など） */
  env?: Record<string, string>
  /** 標準入力に渡す内容。バイナリを `hash-object --stdin` に渡すために Buffer も受ける */
  input?: string | Buffer
}

/** 外部コマンドの実行を差し替えるための型。テストでは `git` / `gh` を呼ばない実装を渡す */
export type GitRunner = (args: string[], cwd: string, options?: RunOptions) => Promise<string>

/** シェルを経由せず git を実行する。呼び出し側は位置引数の前に `--` を置くこと */
export const runGit: GitRunner = (args, cwd, options = {}) => {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      {
        cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...options.env },
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout)
        const detail = String(stderr).trim() || error.message
        reject(new GitError(`git ${args[0]} が失敗しました: ${detail}`, String(stderr), args))
      },
    )
    if (options.input !== undefined) child.stdin?.end(options.input)
  })
}

const PATH_PATTERN = /(?<![\w.-])\/[^\s'"`:]*/g

/** 内部のディレクトリ構成を画面や API に出さないため、絶対パスを伏せる */
export const redactPaths = (text: string): string => text.replace(PATH_PATTERN, '<path>')

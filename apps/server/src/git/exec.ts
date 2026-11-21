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

/** シェルを経由せず git を実行する。呼び出し側は位置引数の前に `--` を置くこと */
export function runGit(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, timeout: GIT_TIMEOUT_MS, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout)
        const detail = String(stderr).trim() || error.message
        reject(new GitError(`git ${args[0]} が失敗しました: ${detail}`, String(stderr), args))
      },
    )
  })
}

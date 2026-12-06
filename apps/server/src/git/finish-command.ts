import { execFile } from 'node:child_process'

const COMMAND_TIMEOUT_MS = 60_000
const MAX_BUFFER_BYTES = 4 * 1024 * 1024

export interface CommandResult {
  isOk: boolean
  stdout: string
  /** プロセスが終了コードを返さなかった（起動失敗・タイムアウト）ときは undefined */
  exitCode?: number
  /** コマンド自体が存在しない（ENOENT） */
  isMissing: boolean
}

/** 完了処理の git / gh 実行。シェルは通さない。失敗の詳細（パス・認証情報を含みうる）は呼び出し側へ渡さない */
export function runCommand(command: string, args: string[], cwd: string): Promise<CommandResult> {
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
        const code = error === null ? 0 : (error as { code?: unknown }).code
        resolve({ isOk: !error, stdout: String(stdout), isMissing, exitCode: typeof code === 'number' ? code : undefined })
      },
    )
  })
}

import { execFileSync } from 'node:child_process'
import path from 'node:path'

const SHELL_TIMEOUT_MS = 3000
const MARKER = '__SOMA_KANBAN_PATH__'

/**
 * GUI アプリや launchd 経由で起動すると PATH が最小限になり、~/.local/bin などの claude が見つからない。
 * ログインシェルの PATH を取り込み、既存の PATH を先頭に残したまま足りない分だけ後ろに足す。
 * マーカーで挟むのは、rc ファイルが余計な出力をしても PATH だけ取り出すため。
 */
export function mergePaths(current: string, fromShell: string): string {
  const seen = new Set<string>()
  return [...current.split(path.delimiter), ...fromShell.split(path.delimiter)]
    .filter((dir) => path.isAbsolute(dir) && !seen.has(dir) && seen.add(dir))
    .join(path.delimiter)
}

export function extractMarkedPath(output: string): string | undefined {
  return new RegExp(`${MARKER}(.*?)${MARKER}`, 's').exec(output)?.[1]?.trim() || undefined
}

export function importLoginShellPath(env: NodeJS.ProcessEnv = process.env): void {
  if (process.platform === 'win32') return
  const shell = env.SHELL || '/bin/zsh'
  try {
    const output = execFileSync(shell, ['-l', '-i', '-c', `printf '${MARKER}%s${MARKER}' "$PATH"`], {
      encoding: 'utf8',
      timeout: SHELL_TIMEOUT_MS,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const shellPath = extractMarkedPath(output)
    if (shellPath) env.PATH = mergePaths(env.PATH ?? '', shellPath)
  } catch (error) {
    // 取れなくても起動は続ける（今の PATH のまま動く）。原因は残す
    console.warn(`could not read PATH from login shell (${shell}): ${(error as Error).message}`)
  }
}

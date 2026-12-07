import { execFile as nodeExecFile } from 'node:child_process'
import type { DevRun } from './dev-auth.js'

export interface ShouldOpenBrowserInput {
  platform: NodeJS.Platform
  /** SOMA_KANBAN_NO_OPEN の値 */
  noOpen: string | undefined
  devRun: DevRun | null
  isFirstLaunchOfRun: boolean
}

/** dev の再起動（同じ run の 2 回目以降）ではタブを増やさない */
export function shouldOpenBrowser(input: ShouldOpenBrowserInput): boolean {
  return input.platform === 'darwin'
    && input.noOpen !== '1'
    && (input.devRun === null || input.isFirstLaunchOfRun)
}

export type ExecFileLike = (file: string, args: string[], callback: (error: Error | null) => void) => void

export function openInBrowser(url: string, execFile: ExecFileLike = nodeExecFile): void {
  execFile('open', [url], (error) => {
    // error.message にはコマンド引数（= 起動コード）が含まれるので出さない
    if (error) console.error('Could not open the browser automatically; use the URL above.')
  })
}

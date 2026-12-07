import type { DevOriginCheckResult } from './dev-origin-probe.js'

export interface AnnounceLaunchUrlOptions {
  /** 起動コード付き URL */
  url: string
  /** dev で開く Vite のオリジン。本番（サーバ自身が配信）では undefined */
  devOrigin: string | undefined
  shouldOpenBrowser: boolean
  verifyDevOrigin: (origin: string) => Promise<DevOriginCheckResult>
  openBrowser: (url: string) => void
  log: (message: string) => void
  logError: (message: string) => void
}

/**
 * 起動コード付き URL を表示し、必要ならブラウザで開く。
 * dev では開く先が本当にこのサーバへ proxy する Vite だと確かめられたときだけ URL を出す。
 * 別プロセスのページに渡ると、そのページの JS が location.hash から起動コードを読めるため（Issue #30）
 */
export async function announceLaunchUrl(options: AnnounceLaunchUrlOptions): Promise<void> {
  const { devOrigin } = options
  if (devOrigin !== undefined) {
    const result = await options.verifyDevOrigin(devOrigin).catch((): DevOriginCheckResult => 'unreachable')
    if (result !== 'verified') {
      options.logError(devOriginFailureMessage(result, devOrigin))
      return
    }
  }
  // 起動コード付き URL を出すのはここ 1 回だけ（ブラウザが開けない場合に手で開くため）
  options.log(`soma-kanban server listening. Open: ${options.url}`)
  if (options.shouldOpenBrowser) options.openBrowser(options.url)
}

function devOriginFailureMessage(result: Exclude<DevOriginCheckResult, 'verified'>, devOrigin: string): string {
  if (result === 'foreign') {
    return `Another process is using ${devOrigin}, so the launch URL was not shown or opened. Stop that process and run \`npm run dev\` again.`
  }
  return `Could not reach the Vite dev server at ${devOrigin}, so the launch URL was not shown or opened. Check the Vite output and run \`npm run dev\` again.`
}

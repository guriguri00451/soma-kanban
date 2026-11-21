import { execFile as nodeExecFile } from 'node:child_process'
import type { NotifyLevel } from '@soma-kanban/shared'

export interface Notice { title: string; body: string; level: NotifyLevel; taskId?: string }
export interface Notifier { notify(notice: Notice): void }

export interface NotifierOptions {
  enableMac?: boolean
  execFile?: typeof nodeExecFile
  platform?: NodeJS.Platform
}

const MAX_TITLE_LENGTH = 80
const MAX_BODY_LENGTH = 200

/**
 * タスク名はユーザー入力なので、AppleScript の文字列リテラルを抜け出せないようにする。
 * 切り詰めはエスケープの前に行う（エスケープ途中の `\` で切れると文字列が壊れるため）。
 */
export function escapeAppleScript(text: string, maxLength: number): string {
  return text
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .slice(0, maxLength)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
}

export function buildMacScript(notice: Pick<Notice, 'title' | 'body'>): string {
  const body = escapeAppleScript(notice.body, MAX_BODY_LENGTH)
  const title = escapeAppleScript(notice.title, MAX_TITLE_LENGTH)
  return `display notification "${body}" with title "${title}"`
}

export function createNotifier(options: NotifierOptions = {}): Notifier & { onNotice(listener: (n: Notice) => void): () => void } {
  const { enableMac = false, execFile = nodeExecFile, platform = process.platform } = options
  const listeners = new Set<(n: Notice) => void>()

  const warn = (error: unknown) => {
    // 本文（タスク名）をログに残さないため、種類だけ出す
    const kind = (error as NodeJS.ErrnoException | undefined)?.code ?? (error as Error | undefined)?.name ?? 'unknown'
    console.warn(`mac notification failed: ${String(kind)}`)
  }

  return {
    onNotice(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    notify(notice) {
      for (const listener of [...listeners]) listener(notice)
      if (!enableMac || platform !== 'darwin') return
      try {
        execFile('osascript', ['-e', buildMacScript(notice)], (error) => {
          if (error) warn(error)
        })
      } catch (error) {
        warn(error)
      }
    },
  }
}

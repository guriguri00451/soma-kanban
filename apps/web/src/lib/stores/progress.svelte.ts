import type { ServerMessage } from '@soma-kanban/shared'

/** タスクの一行と、その出どころ。承認ボタンはこの出どころと許可ダイアログの印が揃うときだけ出す */
export interface ProgressEntry {
  line: string
  sessionId?: string
  permission?: boolean
}

/** タスクごとの「今やっていること一行」。server が間引き済みで流す `task:progress` をそのまま持つ */
export class ProgressStore {
  entries = $state<Record<string, ProgressEntry>>({})

  lineFor(taskId: string): string {
    return this.entries[taskId]?.line ?? ''
  }

  entryFor(taskId: string): ProgressEntry | undefined {
    return this.entries[taskId]
  }

  handleMessage(message: ServerMessage): void {
    if (message.type !== 'task:progress') return
    if (message.line === '') {
      // 空は「終了・running でなくなった」の合図。古い一行を残さない
      const { [message.taskId]: _cleared, ...rest } = this.entries
      this.entries = rest
      return
    }
    this.entries = {
      ...this.entries,
      [message.taskId]: { line: message.line, sessionId: message.sessionId, permission: message.permission },
    }
  }
}

import type { ServerMessage } from '@soma-kanban/shared'

/** タスクごとの「今やっていること一行」。server が間引き済みで流す `task:progress` をそのまま持つ */
export class ProgressStore {
  lines = $state<Record<string, string>>({})

  lineFor(taskId: string): string {
    return this.lines[taskId] ?? ''
  }

  handleMessage(message: ServerMessage): void {
    if (message.type !== 'task:progress') return
    if (message.line === '') {
      // 空は「終了・running でなくなった」の合図。古い一行を残さない
      const { [message.taskId]: _cleared, ...rest } = this.lines
      this.lines = rest
      return
    }
    this.lines = { ...this.lines, [message.taskId]: message.line }
  }
}

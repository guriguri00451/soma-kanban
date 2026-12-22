import type { ServerMessage, Task } from '@soma-kanban/shared'
import type { MockServer } from './mock-api'

const BASE_TIME = '2026-01-01T09:00:00.000Z'
// WS の接続完了を待つ猶予
const MOCK_PROGRESS_DELAY_MS = 600

/** タスク一覧の親子の字下げと、実行中の「いま」を `?mock` で確認するためのデータ */
export function installTasksMock(server: MockServer): void {
  const child: Task = {
    id: 't-6-child',
    projectId: 'p-game',
    title: '当たり判定のテストを書く',
    description: '',
    column: 'todo',
    order: 2,
    manualOverride: false,
    parentId: 't-6',
    role: 'worker',
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
  }
  server.state.tasks.push(child)

  const progress: ServerMessage = { type: 'task:progress', taskId: 't-6', line: 'src/save.ts にスコア保存を書いています', sessionId: 's-5' }
  setTimeout(() => server.emit(progress), MOCK_PROGRESS_DELAY_MS)
}

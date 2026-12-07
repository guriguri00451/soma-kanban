import type { Stores } from '../../lib/stores'

// 応答待ちの間に別のタスクへ移って戻ると、ダイアログは作り直される。同じ削除を二度送らないよう部品の外で覚える
const inFlight = new WeakMap<Stores, Map<string, Promise<boolean>>>()

export function deleteTask(taskId: string, stores: Stores): Promise<boolean> {
  const pending = inFlight.get(stores) ?? new Map<string, Promise<boolean>>()
  inFlight.set(stores, pending)
  const running = pending.get(taskId)
  if (running) return running
  const removed = stores.tasks.remove(taskId).finally(() => pending.delete(taskId))
  pending.set(taskId, removed)
  return removed
}

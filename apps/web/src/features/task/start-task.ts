import type { Stores } from '../../lib/stores'
import type { ApiClient } from '../../lib/api/client'
import { runTask, type RunTaskResult } from '../flow/compose/run-task'
import { loadDefaultPresetId } from '../terminal/default-preset'

// タスクを切り替えると部品は作り直される。起動の応答待ちを部品の外で覚えないと、
// 戻ってきて押し直したときにストアへセッションが届く前で 2 つ起動してしまう
const inFlight = new WeakMap<Stores, Map<string, Promise<RunTaskResult>>>()

export function startTask(taskId: string, stores: Stores, api: ApiClient): Promise<RunTaskResult> {
  const pending = inFlight.get(stores) ?? new Map<string, Promise<RunTaskResult>>()
  inFlight.set(stores, pending)
  const running = pending.get(taskId)
  if (running) return running
  const started = runTask(taskId, {
    sessions: stores.sessions,
    listPresets: () => api.listPresets(),
    loadDefaultPresetId,
  }).finally(() => pending.delete(taskId))
  pending.set(taskId, started)
  return started
}

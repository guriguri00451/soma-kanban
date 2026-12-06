import type { FinishResponse } from '@soma-kanban/shared'
import type { ApiClient } from '../../../lib/api/client'
import type { Stores } from '../../../lib/stores'
import { classifyFinishError } from './finish-state'

export class FinishRun {
  isSubmitting = $state(false)
  /** サーバは結果を保存しないので、再読み込みすると失われる */
  result = $state.raw<FinishResponse | undefined>()
  hasChanged = $state(false)
  conflictMessage = $state<string | undefined>()
  submitError = $state<string | undefined>()
  /** 増えたら、表示中のプレビューは古い。取り直すまで実行させない */
  previewRevision = $state(0)

  async submit(api: Pick<ApiClient, 'finishTask'>, tasks: Stores['tasks'], taskId: string, expectedHead: string): Promise<void> {
    // disabled 属性は描画後にしか効かないので、同じ tick の連打はここで止める
    if (this.isSubmitting || this.result) return
    this.isSubmitting = true
    this.submitError = undefined
    try {
      this.result = await api.finishTask(taskId, { expectedHead })
      this.hasChanged = false
      // WS が切れていても、タスクが完了へ移ったことを画面に反映する
      await tasks.load()
    } catch (error) {
      const failure = classifyFinishError(error)
      if (failure.kind === 'head_mismatch') {
        this.hasChanged = true
        this.previewRevision++
      } else if (failure.kind === 'conflict') {
        this.conflictMessage = failure.message
      } else {
        this.submitError = failure.message
      }
    } finally {
      this.isSubmitting = false
    }
  }

  recheck(): void {
    this.conflictMessage = undefined
    this.hasChanged = false
    this.previewRevision++
  }
}

// 送信中にタスクが完了へ移ると部品が差し替わる。送信中の印と結果は部品の外で持つ
const runs = new WeakMap<Stores, Map<string, FinishRun>>()

export function finishRunFor(stores: Stores, taskId: string): FinishRun {
  const byTask = runs.get(stores) ?? new Map<string, FinishRun>()
  runs.set(stores, byTask)
  const run = byTask.get(taskId) ?? new FinishRun()
  byTask.set(taskId, run)
  return run
}

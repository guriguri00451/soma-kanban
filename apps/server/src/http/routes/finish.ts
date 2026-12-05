import type { Hono } from 'hono'
import {
  API_PATHS,
  FINISH_HEAD_MISMATCH_MESSAGE,
  type FinishMode,
  type FinishPreview,
  type FinishResponse,
  type Task,
} from '@soma-kanban/shared'
import { FinishError, FINISH_ERROR_MESSAGES } from '../../git/finish.js'
import type { AppServices } from '../../services.js'
import type { AppEnv } from '../app.js'
import { ApiRequestError, badRequest, conflict, found, pathId, readJsonBody, stringField } from './validate.js'

const COMMIT_SHA_PATTERN = /^[0-9a-f]{40,64}$/
const MAX_SHA_LENGTH = 64

function requireWorkBranch(task: Task): { branch: string; worktreePath: string } {
  if (task.branch === undefined || task.worktreePath === undefined) throw badRequest('このタスクには作業ブランチがありません')
  return { branch: task.branch, worktreePath: task.worktreePath }
}

/** FinishError は固定文言だけを返す。想定外の例外は handleRouteError が 500 の固定文言にする */
function toApiError(error: unknown): unknown {
  if (!(error instanceof FinishError)) return error
  switch (error.kind) {
    case 'head_mismatch':
      return conflict(FINISH_HEAD_MISMATCH_MESSAGE)
    case 'busy':
    case 'already_done':
      return conflict(error.message)
    case 'invalid_branch':
      return badRequest(FINISH_ERROR_MESSAGES.invalid_branch)
    case 'cannot_create_pr':
    case 'push_failed':
    case 'pr_failed':
    case 'merge_blocked':
    case 'merge_conflict':
    case 'merge_failed':
      return new ApiRequestError(422, 'git_error', error.message)
  }
}

export function registerFinishRoutes(app: Hono<AppEnv>, services: AppServices): void {
  const { store, events, finish } = services
  const finishModeOf = (task: Task): FinishMode => store.projects.get(task.projectId)?.finishMode ?? 'pr'

  app.get(API_PATHS.taskFinishPreview(':id'), async (c) => {
    const task = found(store.tasks.get(pathId(c, 'タスク')), 'タスク')
    const { branch, worktreePath } = requireWorkBranch(task)
    try {
      return c.json<FinishPreview>(await finish.preview({ taskId: task.id, worktreePath, branch, mode: finishModeOf(task) }))
    } catch (error) {
      throw toApiError(error)
    }
  })

  app.post(API_PATHS.taskFinish(':id'), async (c) => {
    const task = found(store.tasks.get(pathId(c, 'タスク')), 'タスク')
    const body = await readJsonBody(c)
    const expectedHead = stringField(body, 'expectedHead', { min: 1, max: MAX_SHA_LENGTH })
    if (!COMMIT_SHA_PATTERN.test(expectedHead)) throw badRequest('expectedHead はコミットのハッシュにしてください')
    // 成功済みの再送や、PR 作成後に gh がタイムアウトした再試行で「既に存在」の 422 にならないよう、外向きの操作の前に止める
    if (task.column === 'done') throw conflict(FINISH_ERROR_MESSAGES.already_done)
    const { branch, worktreePath } = requireWorkBranch(task)
    let response: FinishResponse
    try {
      response = await finish.finish({
        taskId: task.id, worktreePath, branch, mode: finishModeOf(task), title: task.title, description: task.description, expectedHead,
      })
    } catch (error) {
      throw toApiError(error)
    }
    // 外向きの操作は済んでいる。移動の失敗で結果を失わないよう、移動はタスクが残っているときだけ行う
    const moved = store.tasks.move(task.id, 'done', 0, { manual: true })
    if (moved) events.publish({ type: 'task:moved', taskId: moved.id, column: moved.column, order: moved.order })
    return c.json<FinishResponse>(response)
  })
}

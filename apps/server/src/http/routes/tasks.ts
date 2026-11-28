import type { Hono } from 'hono'
import {
  API_PATHS,
  COLUMNS,
  type CleanupWorktreesResponse,
  type CreateTaskResponse,
  type ListTasksResponse,
  type MoveTaskResponse,
  type TaskColumn,
  type UpdateTaskResponse,
} from '@soma-kanban/shared'
import { taskBranchName } from '../../git/index.js'
import type { AppServices } from '../../services.js'
import type { AppEnv } from '../app.js'
import { stopTaskActivity } from './cleanup.js'
import {
  created, describeGitError, enumField, found, gitApiError, idField, noContent, nonNegativeIntField, optionalBooleanField,
  optionalQueryId, optionalStringField, pathId, readJsonBody, stringField,
} from './validate.js'

const MAX_TITLE_LENGTH = 200
const MAX_DESCRIPTION_LENGTH = 10_000
const COLUMN_IDS: readonly TaskColumn[] = COLUMNS.map((column) => column.id)

export function registerTaskRoutes(app: Hono<AppEnv>, services: AppServices): void {
  const { store, events, worktrees, autoRun } = services

  app.get(API_PATHS.tasks, (c) => {
    const projectId = optionalQueryId(c, 'projectId')
    return c.json<ListTasksResponse>({ tasks: store.tasks.list(projectId === undefined ? {} : { projectId }) })
  })

  app.post(API_PATHS.tasks, async (c) => {
    const body = await readJsonBody(c)
    const projectId = idField(body, 'projectId')
    const title = stringField(body, 'title', { min: 1, max: MAX_TITLE_LENGTH, trim: true })
    const description = optionalStringField(body, 'description', { max: MAX_DESCRIPTION_LENGTH, allowNul: true }) ?? ''
    const createWorktree = optionalBooleanField(body, 'createWorktree') ?? false
    const project = found(store.projects.get(projectId), 'プロジェクト')

    const task = store.tasks.create({ projectId, title, description })
    if (!createWorktree) return created(c, { task } satisfies CreateTaskResponse)

    // ブランチ名に task.id が要るため、先に作って失敗したら取り消す（失敗時にタスクを残さない）
    try {
      const worktree = await worktrees.create({
        projectPath: project.path,
        projectName: project.name,
        branch: taskBranchName(title, task.id),
      })
      const updated = store.tasks.update(task.id, { branch: worktree.branch, worktreePath: worktree.worktreePath })
      return created(c, { task: found(updated, 'タスク') } satisfies CreateTaskResponse)
    } catch (error) {
      store.tasks.delete(task.id)
      throw gitApiError('worktree の作成に失敗しました', error)
    }
  })

  app.patch(API_PATHS.task(':id'), async (c) => {
    const id = pathId(c, 'タスク')
    found(store.tasks.get(id), 'タスク')
    const body = await readJsonBody(c)
    const title = optionalStringField(body, 'title', { min: 1, max: MAX_TITLE_LENGTH, trim: true })
    const description = optionalStringField(body, 'description', { max: MAX_DESCRIPTION_LENGTH, allowNul: true })
    const task = found(store.tasks.update(id, { title, description }), 'タスク')
    return c.json<UpdateTaskResponse>({ task })
  })

  app.post(API_PATHS.taskMove(':id'), async (c) => {
    const id = pathId(c, 'タスク')
    const body = await readJsonBody(c)
    const column = enumField(body, 'column', COLUMN_IDS)
    const order = nonNegativeIntField(body, 'order')
    const previousColumn = found(store.tasks.get(id), 'タスク').column
    const task = found(store.tasks.move(id, column, order, { manual: true }), 'タスク')
    events.publish({ type: 'task:moved', taskId: task.id, column: task.column, order: task.order })
    // 起動の入力待ちに数秒かかるので、移動のレスポンスは待たせない。失敗は notify で画面に出る
    void autoRun.maybeStart(task, previousColumn)
    return c.json<MoveTaskResponse>({ task })
  })

  app.delete(API_PATHS.task(':id'), async (c) => {
    const task = found(store.tasks.get(pathId(c, 'タスク')), 'タスク')
    await stopTaskActivity(services, task.id)
    store.tasks.delete(task.id)
    if (task.worktreePath !== undefined) {
      console.warn(`task ${task.id} deleted; worktree and branch left in place: ${task.worktreePath} (${task.branch ?? 'no branch'})`)
    }
    return noContent(c)
  })

  // 一括削除は戻せないので、Done だけを対象にし、dirty な worktree は git 側の拒否に任せて残す
  app.post(API_PATHS.worktreesCleanup, async (c) => {
    const body = await readJsonBody(c)
    const projectId = optionalStringField(body, 'projectId', { min: 1, max: 200 })
    const response: CleanupWorktreesResponse = { removed: [], skipped: [] }
    const targets = store.tasks
      .list(projectId === undefined ? {} : { projectId })
      .filter((task) => task.column === 'done' && task.worktreePath !== undefined)
    for (const task of targets) {
      const worktreePath = task.worktreePath!
      const project = store.projects.get(task.projectId)
      if (!project) {
        response.skipped.push({ taskId: task.id, worktreePath, reason: 'プロジェクトが見つかりません' })
        continue
      }
      try {
        await worktrees.remove({ projectPath: project.path, worktreePath })
      } catch (error) {
        response.skipped.push({ taskId: task.id, worktreePath, reason: describeGitError(error) })
        continue
      }
      // 削除に成功してから止める。dirty で残す worktree のセッションを巻き添えにしない
      await stopTaskActivity(services, task.id)
      store.tasks.update(task.id, { worktreePath: undefined })
      response.removed.push({ taskId: task.id, worktreePath })
    }
    return c.json<CleanupWorktreesResponse>(response)
  })
}

import fs from 'node:fs/promises'
import path from 'node:path'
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
import { GithubTaskError } from '../../github/index.js'
import { removeAttachmentCopies } from '../../attachments/workdir.js'
import { taskBranchName, worktreeBaseDir } from '../../git/index.js'
import type { AppServices } from '../../services.js'
import type { AppEnv } from '../app.js'
import { stopTaskActivity } from './cleanup.js'
import { toGithubApiError } from './github.js'
import {
  created, describeGitError, enumField, found, gitApiError, idField, noContent, nonNegativeIntField, optionalBooleanField,
  optionalQueryId, optionalStringField, pathId, readJsonBody, stringField,
} from './validate.js'

const MAX_TITLE_LENGTH = 200
const MAX_DESCRIPTION_LENGTH = 10_000
const COLUMN_IDS: readonly TaskColumn[] = COLUMNS.map((column) => column.id)

export function registerTaskRoutes(app: Hono<AppEnv>, services: AppServices): void {
  const { store, events, worktrees, autoRun, attachments, github } = services

  app.get(API_PATHS.tasks, (c) => {
    const projectId = optionalQueryId(c, 'projectId')
    return c.json<ListTasksResponse>({ tasks: store.tasks.list(projectId === undefined ? {} : { projectId }) })
  })

  app.post(API_PATHS.tasks, async (c) => {
    const body = await readJsonBody(c)
    const projectId = idField(body, 'projectId')
    const rawTitle = stringField(body, 'title', { min: 1, max: MAX_TITLE_LENGTH, trim: true })
    const rawDescription = optionalStringField(body, 'description', { max: MAX_DESCRIPTION_LENGTH, allowNul: true }) ?? ''
    const createWorktree = optionalBooleanField(body, 'createWorktree') ?? false
    const project = found(store.projects.get(projectId), 'プロジェクト')

    // Issue 連携が ON で題名が Issue の URL のときだけ gh を呼ぶ。OFF なら URL も普通の題名のまま
    const imported = await github.importIssue(project, rawTitle).catch((error: unknown) => {
      throw error instanceof GithubTaskError ? toGithubApiError(error) : error
    })
    const title = imported?.title ?? rawTitle
    const description = imported
      ? [imported.description, rawDescription].filter((text) => text.trim() !== '').join('\n\n').slice(0, MAX_DESCRIPTION_LENGTH)
      : rawDescription

    const createdTask = store.tasks.create({ projectId, title, description })
    const task = imported ? found(store.tasks.setIssue(createdTask.id, { number: imported.number, url: imported.url }), 'タスク') : createdTask
    const respond = async () => {
      // Issue の作成失敗はタスクの作成を止めない（カードにエラーとして残る）
      const withIssue = await github.onTaskCreated(task.id)
      return created(c, { task: found(withIssue, 'タスク') } satisfies CreateTaskResponse)
    }
    if (!createWorktree) return respond()

    // ブランチ名に task.id が要るため、先に作って失敗したら取り消す（失敗時にタスクを残さない）
    try {
      const worktree = await worktrees.create({
        projectPath: project.path,
        projectName: project.name,
        branch: taskBranchName(title, task.id),
      })
      store.tasks.update(task.id, { branch: worktree.branch, worktreePath: worktree.worktreePath })
    } catch (error) {
      store.tasks.delete(task.id)
      throw gitApiError('worktree の作成に失敗しました', error)
    }
    return respond()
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
    // push と PR 作成は数秒〜かかるので待たせない。結果は task:updated とカードのエラー表示で伝わる
    if (task.column === 'done' && previousColumn !== 'done') void github.onTaskDone(task.id)
    return c.json<MoveTaskResponse>({ task })
  })

  app.delete(API_PATHS.task(':id'), async (c) => {
    const task = found(store.tasks.get(pathId(c, 'タスク')), 'タスク')
    // タスクを消すと worktree の場所を辿れなくなるので、先に worktree を消す。
    // dirty なら作業を失うため、タスクごと削除を拒否する（セッションも止めない）
    if (task.worktreePath !== undefined) await removeWorktreeBeforeTaskDelete(task)
    await stopTaskActivity(services, task.id)
    // worktree と同じ流れで、DB 行より先にファイルを消す（先に DB を消すとディレクトリを辿れず孤児になる）
    await removeAttachmentCopies(task.worktreePath ?? store.projects.get(task.projectId)?.path, store.attachments.list(task.id))
    await attachments.removeAllForTask(task.id)
    store.tasks.delete(task.id)
    return noContent(c)
  })

  async function removeWorktreeBeforeTaskDelete(task: { id: string; projectId: string; worktreePath?: string; branch?: string }): Promise<void> {
    const worktreePath = task.worktreePath!
    const project = store.projects.get(task.projectId)
    const isAlreadyGone = await fs.lstat(worktreePath).then(() => false, () => true)
    if (!project || isAlreadyGone) return
    try {
      await worktrees.remove({ projectPath: project.path, worktreePath })
    } catch (error) {
      // 管理外のパスは触れないので、削除を止めずに残す（RangeError は assertInsideBaseDir の拒否）
      if (error instanceof RangeError) {
        console.warn(`task ${task.id} deleted; worktree outside managed dir left in place: ${worktreePath} (${task.branch ?? 'no branch'})`)
        return
      }
      throw gitApiError('worktree を削除できないためタスクを削除しませんでした', error)
    }
  }

  // 一括削除は戻せないので、Done だけを対象にし、dirty な worktree は git 側の拒否に任せて残す
  app.post(API_PATHS.worktreesCleanup, async (c) => {
    const body = await readJsonBody(c)
    const projectId = optionalStringField(body, 'projectId', { min: 1, max: 200 })
    const response: CleanupWorktreesResponse = { removed: [], skipped: [], orphans: { removed: [], skipped: [] } }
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
    await cleanupOrphanWorktrees(projectId, response)
    return c.json<CleanupWorktreesResponse>(response)
  })

  // タスクが先に消えて参照を失った worktree を、保存先ディレクトリ配下から探して消す。ブランチは残す
  async function cleanupOrphanWorktrees(projectId: string | undefined, response: CleanupWorktreesResponse): Promise<void> {
    const referenced = new Set<string>()
    for (const task of store.tasks.list()) {
      if (task.worktreePath !== undefined) referenced.add(await realPathOrSelf(task.worktreePath))
    }
    const projects = store.projects.list().filter((project) => projectId === undefined || project.id === projectId)
    for (const project of projects) {
      const baseDir = await realPathOrSelf(worktreeBaseDir(project.path, project.name))
      const registered = await worktrees.list(project.path).catch(() => [])
      for (const entry of registered) {
        const entryPath = await realPathOrSelf(entry.path)
        if (!entryPath.startsWith(baseDir + path.sep) || referenced.has(entryPath)) continue
        try {
          await worktrees.remove({ projectPath: project.path, worktreePath: entry.path })
          response.orphans.removed.push(entry.path)
        } catch (error) {
          response.orphans.skipped.push({ worktreePath: entry.path, reason: describeGitError(error) })
        }
      }
    }
  }
}

const realPathOrSelf = (target: string): Promise<string> => fs.realpath(target).catch(() => path.resolve(target))

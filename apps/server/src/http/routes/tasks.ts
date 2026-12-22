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
  type Task,
  type TaskColumn,
  type UpdateTaskResponse,
} from '@soma-kanban/shared'
import { GithubTaskError } from '../../github/index.js'
import { removeAttachmentCopies } from '../../attachments/workdir.js'
import { taskBranchName, worktreeBaseDir } from '../../git/index.js'
import { UncommittedChangesError, WorktreeStatusError } from '../../git/worktree.js'
import type { AppServices } from '../../services.js'
import type { AppEnv } from '../app.js'
import { stopTaskActivity } from './cleanup.js'
import { toGithubApiError } from './github.js'
import {
  ApiRequestError, conflict, created, describeGitError, enumField, found, gitApiError, idField, noContent, nonNegativeIntField,
  optionalBooleanField, optionalQueryId, optionalStringField, pathId, readJsonBody, stringField,
} from './validate.js'

const MAX_TITLE_LENGTH = 200
const MAX_DESCRIPTION_LENGTH = 10_000
const COLUMN_IDS: readonly TaskColumn[] = COLUMNS.map((column) => column.id)

export const DELETE_ERROR_MESSAGES = {
  in_progress: 'このタスクは削除中です',
  uncommitted: '未コミットの変更があるため、タスクを削除しませんでした',
  uncommitted_after_stop: '停止後に未コミットの変更が見つかったため、worktree とタスクは削除していません（セッションは停止しました）',
  stop_failed: '実行中の処理を停止できなかったため、worktree とタスクは削除していません',
  remove_failed: 'worktree を削除できないためタスクを削除しませんでした',
} as const

// git の出力は絶対パスを含み得るので、確認で残した理由は固定文言にする
export const CLEANUP_SKIP_REASONS = {
  dirty: '未コミットの変更か未追跡のファイルがあるため残しました',
  statusUnknown: 'worktree の状態を確認できないため残しました',
  removeFailed: 'worktree を削除できないため残しました',
} as const

interface WorktreeTarget { projectPath: string; worktreePath: string }

export function registerTaskRoutes(app: Hono<AppEnv>, services: AppServices): void {
  const { store, events, worktrees, sessions, play, autoRun, attachments, github } = services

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
        sharedFiles: project.sharedFiles,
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
    // 最初の await より前に塞ぐ。確認や停止の合間に起動されると、消す worktree でエージェントが動く
    const unblockStarts = sessions.blockStarts(task.id)
    if (!unblockStarts) throw conflict(DELETE_ERROR_MESSAGES.in_progress)
    try {
      await deleteTask(task)
    } finally {
      unblockStarts()
    }
    return noContent(c)
  })

  async function deleteTask(task: Task): Promise<void> {
    // dirty なら作業を失うため、何も止めず何も消さずに拒否する
    const removable = await checkWorktree(await findWorktreeTarget(task), task, DELETE_ERROR_MESSAGES.uncommitted)
    await stopBeforeDelete(task.id)
    if (removable) await removeStoppedWorktree(removable, task)
    // worktree と同じ流れで、DB 行より先にファイルを消す（先に DB を消すとディレクトリを辿れず孤児になる）
    await removeAttachmentCopies(task.worktreePath ?? store.projects.get(task.projectId)?.path, store.attachments.list(task.id))
    await attachments.removeAllForTask(task.id)
    store.tasks.delete(task.id)
  }

  async function findWorktreeTarget(task: Task): Promise<WorktreeTarget | undefined> {
    const { worktreePath } = task
    const project = store.projects.get(task.projectId)
    if (worktreePath === undefined || !project) return undefined
    const isAlreadyGone = await fs.lstat(worktreePath).then(() => false, () => true)
    return isAlreadyGone ? undefined : { projectPath: project.path, worktreePath }
  }

  /** 消してよい worktree を返す。管理外のパスは触れないので、削除を止めずに残して undefined */
  async function checkWorktree(target: WorktreeTarget | undefined, task: Task, dirtyMessage: string): Promise<WorktreeTarget | undefined> {
    if (!target) return undefined
    try {
      await worktrees.assertClean(target)
      return target
    } catch (error) {
      return leaveUnmanagedOrThrow(error, target, task, dirtyMessage)
    }
  }

  async function removeStoppedWorktree(target: WorktreeTarget, task: Task): Promise<void> {
    // 停止の途中でエージェントが書いた可能性があるので、消す直前にもう一度確かめる
    if (!await checkWorktree(target, task, DELETE_ERROR_MESSAGES.uncommitted_after_stop)) return
    try {
      await worktrees.remove(target)
    } catch (error) {
      leaveUnmanagedOrThrow(error, target, task, DELETE_ERROR_MESSAGES.uncommitted_after_stop)
    }
  }

  function leaveUnmanagedOrThrow(error: unknown, target: WorktreeTarget, task: Task, dirtyMessage: string): undefined {
    // RangeError は assertInsideBaseDir の拒否
    if (error instanceof RangeError) {
      console.warn(`task ${task.id} deleted; worktree outside managed dir left in place: ${target.worktreePath} (${task.branch ?? 'no branch'})`)
      return undefined
    }
    if (error instanceof UncommittedChangesError) throw new ApiRequestError(422, 'git_error', dirtyMessage)
    // git の出力は絶対パスを含むので、応答は固定文言にしてログにだけ残す
    console.error(`[tasks] could not remove worktree of ${task.id}: ${describeGitError(error)}`)
    throw new ApiRequestError(422, 'git_error', DELETE_ERROR_MESSAGES.remove_failed)
  }

  async function stopBeforeDelete(taskId: string): Promise<void> {
    try {
      await sessions.stopTaskSessions(taskId)
      if (play.get(taskId).status !== 'stopped') await play.stop(taskId)
    } catch (error) {
      console.error(`[tasks] could not stop activity of ${taskId}:`, error instanceof Error ? error.name : 'unknown error')
      throw conflict(DELETE_ERROR_MESSAGES.stop_failed)
    }
  }

  // 一括削除は戻せないので、Done だけを対象にし、dirty や状態を確認できない worktree は worktrees.remove の確認で残す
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
        response.skipped.push({ taskId: task.id, worktreePath, reason: cleanupSkipReason(error, worktreePath) })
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
          response.orphans.skipped.push({ worktreePath: entry.path, reason: cleanupSkipReason(error, entry.path) })
        }
      }
    }
  }
}

function cleanupSkipReason(error: unknown, worktreePath: string): string {
  if (error instanceof UncommittedChangesError) return CLEANUP_SKIP_REASONS.dirty
  if (error instanceof WorktreeStatusError) return CLEANUP_SKIP_REASONS.statusUnknown
  // stderr には lock の理由など任意の文字列が入るので、応答には出さずログにだけ残す
  console.error(`[tasks] cleanup could not remove worktree ${worktreePath}: ${describeGitError(error)}`)
  return CLEANUP_SKIP_REASONS.removeFailed
}

const realPathOrSelf = (target: string): Promise<string> => fs.realpath(target).catch(() => path.resolve(target))

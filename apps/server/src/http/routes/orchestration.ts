import type { Context } from 'hono'
import type { Hono } from 'hono'
import {
  API_PATHS, CHILD_TASK_ROLES,
  type CreateChildTaskResponse, type GetOrchestrationSettingsResponse, type UpdateOrchestrationSettingsResponse, type ListChildTasksResponse, type MergeChildrenResponse, type SendChildFeedbackResponse,
  type GetTaskPlanResponse, type UpdateTaskPlanResponse,
} from '@soma-kanban/shared'
import { MAX_DESCRIPTION_CHARS, OrchestrationError } from '../../sessions/index.js'
import { InvalidOrchestrationSettingsError } from '../../store/orchestration-settings.js'
import type { AppServices } from '../../services.js'
import type { AppEnv } from '../app.js'
import {
  ApiRequestError, badRequest, checkString, created, enumField, idField, optionalBooleanField, optionalStringField,
  readJsonBody, stringField, notFound, MAX_ID_LENGTH,
} from './validate.js'

const MAX_TITLE_LENGTH = 200
const MAX_MESSAGE_LENGTH = 10_000
const MAX_MERGE_TARGETS = 50

function toApiError(error: OrchestrationError): ApiRequestError {
  switch (error.kind) {
    case 'not_found': return new ApiRequestError(404, 'not_found', error.message)
    case 'forbidden': return new ApiRequestError(403, 'forbidden', error.message)
    case 'conflict': return new ApiRequestError(409, 'conflict', error.message)
    case 'git_error': return new ApiRequestError(422, 'git_error', error.message)
    case 'session_not_running': return new ApiRequestError(409, 'session_not_running', error.message)
    case 'bad_request': return new ApiRequestError(400, 'bad_request', error.message)
  }
}

async function translate<T>(work: () => T | Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    throw error instanceof OrchestrationError ? toApiError(error) : error
  }
}

function pathParam(c: Context, name: string, what: string): string {
  const value = c.req.param(name)
  if (typeof value !== 'string' || value === '' || value.length > MAX_ID_LENGTH || value.includes('\0')) throw notFound(what)
  return value
}

export function registerOrchestrationRoutes(app: Hono<AppEnv>, services: AppServices): void {
  const { orchestration } = services

  /**
   * hook トークン（親セッション）で来た場合は、そのセッションが :parentId 自身のものでなければ拒否する。
   * これで「自分の子だけ」を保証する。他セッション（子を含む）のトークンでは親として振る舞えない。
   * マスター・セッショントークンはフル権限なので、この確認を通さない（子が親の下にあるかは各処理が見る）
   */
  function authorizeParent(c: Context<AppEnv>, parentId: string): void {
    const hookSessionId = c.get('hookSessionId')
    if (hookSessionId !== undefined && !orchestration.isSessionOfTask(hookSessionId, parentId)) {
      throw new ApiRequestError(403, 'forbidden', 'このトークンでは他のタスクの子は操作できません')
    }
  }

  // hook トークンはこのルートを通らない（app.ts の許可リストに無い）。設定は人が変えるもの
  app.get(API_PATHS.orchestrationSettings, async (c) => c.json<GetOrchestrationSettingsResponse>(await services.orchestrationSettings.get()))

  app.put(API_PATHS.orchestrationSettings, async (c) => {
    const body = await readJsonBody(c)
    try {
      const settings = await services.orchestrationSettings.set(body.presets, (id) => services.store.presets.get(id) !== undefined, body.models)
      return c.json<UpdateOrchestrationSettingsResponse>(settings)
    } catch (error) {
      if (error instanceof InvalidOrchestrationSettingsError) throw badRequest(error.message)
      throw error
    }
  })

  app.post(API_PATHS.taskChildren(':parentId'), async (c) => {
    const parentId = pathParam(c, 'parentId', '親タスク')
    authorizeParent(c, parentId)
    const body = await readJsonBody(c)
    const title = stringField(body, 'title', { min: 1, max: MAX_TITLE_LENGTH, trim: true })
    const description = optionalStringField(body, 'description', { max: MAX_DESCRIPTION_CHARS, allowNul: true })
    const role = enumField(body, 'role', CHILD_TASK_ROLES)
    const createWorktree = optionalBooleanField(body, 'createWorktree')
    // 契約（CreateChildTaskRequest）にはまだ無い任意項目。役割ごとのプリセットを親が選ぶために受け取る
    const presetId = body.presetId === undefined ? undefined : checkString(body.presetId, 'presetId', { min: 1, max: MAX_ID_LENGTH })
    const task = await translate(() => orchestration.createChild(parentId, { title, role, description, createWorktree, presetId }))
    return created(c, { task } satisfies CreateChildTaskResponse)
  })

  app.get(API_PATHS.taskChildren(':parentId'), async (c) => {
    const parentId = pathParam(c, 'parentId', '親タスク')
    authorizeParent(c, parentId)
    return c.json<ListChildTasksResponse>(await translate(() => orchestration.listChildren(parentId)))
  })

  app.post(API_PATHS.taskChildFeedback(':parentId', ':childId'), async (c) => {
    const parentId = pathParam(c, 'parentId', '親タスク')
    const childId = pathParam(c, 'childId', '子タスク')
    authorizeParent(c, parentId)
    const body = await readJsonBody(c)
    const message = stringField(body, 'message', { min: 1, max: MAX_MESSAGE_LENGTH, trim: true })
    return c.json<SendChildFeedbackResponse>(await translate(() => orchestration.sendFeedback(parentId, childId, message)))
  })

  app.get(API_PATHS.taskPlan(':parentId'), async (c) => {
    const parentId = pathParam(c, 'parentId', '親タスク')
    authorizeParent(c, parentId)
    return c.json<GetTaskPlanResponse>(await translate(() => orchestration.readPlan(parentId)))
  })

  app.put(API_PATHS.taskPlan(':parentId'), async (c) => {
    const parentId = pathParam(c, 'parentId', '親タスク')
    authorizeParent(c, parentId)
    const body = await readJsonBody(c)
    // 依頼文の長さで残りが変わるので、最終的な上限は書き込み後の概要全体でサービスが見る
    const plan = stringField(body, 'plan', { max: MAX_DESCRIPTION_CHARS })
    return c.json<UpdateTaskPlanResponse>(await translate(() => orchestration.writePlan(parentId, plan)))
  })

  app.post(API_PATHS.taskOrchestrationMerge(':parentId'), async (c) => {
    const parentId = pathParam(c, 'parentId', '親タスク')
    authorizeParent(c, parentId)
    const body = await readJsonBody(c)
    const workName = stringField(body, 'workName', { min: 1, max: 200 })
    const childIds = parseChildIds(body.childIds)
    return c.json<MergeChildrenResponse>(await translate(() => orchestration.merge(parentId, workName, childIds)))
  })
}

function parseChildIds(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > MAX_MERGE_TARGETS) throw badRequest(`childIds は ${MAX_MERGE_TARGETS} 件以下の配列にしてください`)
  return value.map((entry) => idField({ childIds: entry }, 'childIds'))
}

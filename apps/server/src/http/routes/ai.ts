import type { Hono } from 'hono'
import {
  API_PATHS,
  type GetAiContextResponse,
  type ListAiRolesResponse,
  type RefreshAiContextResponse,
  type TaskChatMessage,
  type TaskChatResponse,
  type UpdateAiContextResponse,
  type UpdateAiRolesResponse,
} from '@soma-kanban/shared'
import { InvalidIdError, MAX_OVERVIEW_LENGTH } from '../../ai/context-store.js'
import { parseChatReply } from '../../ai/drafts.js'
import { generateOverview } from '../../ai/overview.js'
import { MAX_MESSAGES, MAX_MESSAGE_CHARS, buildChatPrompt } from '../../ai/prompt.js'
import { InvalidRolesError } from '../../ai/roles.js'
import { pickSupportedPreset } from '../../ai/startup.js'
import { AgentRunError, UnsupportedAgentError } from '../../ai/runner.js'
import type { AppServices } from '../../services.js'
import type { AppEnv } from '../app.js'
import {
  ApiRequestError, badRequest, conflict, found, idField, isRecord, pathId, readJsonBody, stringField,
} from './validate.js'

const CHAT_BUSY_MESSAGE = 'このプロジェクトでは別のチャットを実行中です。完了してからもう一度送ってください'
const AGENT_FAILED_MESSAGE = 'AI の実行に失敗しました。時間をおいてもう一度試してください'
const BACKGROUND_FAILURE_MESSAGE = 'プロジェクト概要の生成に失敗しました'

function parseMessages(value: unknown): TaskChatMessage[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_MESSAGES) {
    throw badRequest(`messages は 1〜${MAX_MESSAGES} 件の配列にしてください`)
  }
  const messages = value.map((entry: unknown, index): TaskChatMessage => {
    if (!isRecord(entry)) throw badRequest(`messages[${index}] は JSON オブジェクトにしてください`)
    if (entry.role !== 'user' && entry.role !== 'assistant') {
      throw badRequest(`messages[${index}].role は user / assistant のいずれかにしてください`)
    }
    const content = stringField(entry, 'content', { min: 1, max: MAX_MESSAGE_CHARS })
    return { role: entry.role, content }
  })
  // 最後が assistant だと、AI は応答すべき相手の発言が無い状態で実行される
  if (messages[messages.length - 1]?.role !== 'user') throw badRequest('messages の最後は user にしてください')
  return messages
}

export function registerAiRoutes(app: Hono<AppEnv>, services: AppServices): void {
  const { store, ai } = services
  // 同一プロジェクトのチャットを直列化する。AI の実行は数十秒かかり、並走させると CLI を重ねて起動してしまう
  const busyProjects = new Set<string>()

  app.post(API_PATHS.projectTaskChat(':id'), async (c) => {
    const project = found(store.projects.get(pathId(c, 'プロジェクト')), 'プロジェクト')
    const body = await readJsonBody(c)
    const preset = store.presets.get(idField(body, 'presetId'))
    if (!preset) throw badRequest('presetId のプリセットが見つかりません')
    const messages = parseMessages(body.messages)

    if (busyProjects.has(project.id)) throw conflict(CHAT_BUSY_MESSAGE)
    busyProjects.add(project.id)
    try {
      const context = await ai.contextStore.get(project.id)
      // 概要が無くてもチャットは進める。生成は待たず、次回以降のために裏で始めるだけ
      if (context.status === 'missing') {
        void generateOverview({ runAgent: ai.runAgent, preset, project, contextStore: ai.contextStore })
          .catch(() => console.warn(BACKGROUND_FAILURE_MESSAGE))
      }
      const roles = await ai.roleStore.list()
      const prompt = buildChatPrompt({ overview: context.overview, roles, messages })
      const raw = await ai.runAgent({ preset, cwd: project.path, prompt })
      return c.json<TaskChatResponse>(parseChatReply(raw))
    } catch (error) {
      if (error instanceof UnsupportedAgentError) throw badRequest(error.message)
      if (error instanceof AgentRunError) throw new ApiRequestError(502, 'internal_error', AGENT_FAILED_MESSAGE)
      throw error
    } finally {
      busyProjects.delete(project.id)
    }
  })

  app.get(API_PATHS.projectAiContext(':id'), async (c) => {
    const project = found(store.projects.get(pathId(c, 'プロジェクト')), 'プロジェクト')
    return c.json<GetAiContextResponse>(await ai.contextStore.get(project.id))
  })

  app.put(API_PATHS.projectAiContext(':id'), async (c) => {
    const project = found(store.projects.get(pathId(c, 'プロジェクト')), 'プロジェクト')
    const body = await readJsonBody(c)
    const overview = stringField(body, 'overview', { max: MAX_OVERVIEW_LENGTH })
    return c.json<UpdateAiContextResponse>(await ai.contextStore.saveEdited(project.id, overview))
  })

  app.post(API_PATHS.projectAiContextRefresh(':id'), async (c) => {
    const project = found(store.projects.get(pathId(c, 'プロジェクト')), 'プロジェクト')
    const current = await ai.contextStore.get(project.id)
    if (current.status === 'generating') return c.json<RefreshAiContextResponse>(current)
    const preset = pickSupportedPreset(store.presets.list())
    if (!preset) throw badRequest('チャットに対応したプリセットがありません')
    // generateOverview は最初の await より前に排他を取るので、この呼び出しの直後から status は generating になる
    void generateOverview({ runAgent: ai.runAgent, preset, project, contextStore: ai.contextStore, force: true })
      .catch(() => console.warn(BACKGROUND_FAILURE_MESSAGE))
    return c.json<RefreshAiContextResponse>({ ...(await ai.contextStore.read(project.id)), status: 'generating' })
  })

  app.get(API_PATHS.aiRoles, async (c) => c.json<ListAiRolesResponse>({ roles: await ai.roleStore.list() }))

  app.put(API_PATHS.aiRoles, async (c) => {
    const body = await readJsonBody(c)
    try {
      return c.json<UpdateAiRolesResponse>({ roles: await ai.roleStore.replaceAll(body.roles) })
    } catch (error) {
      if (error instanceof InvalidRolesError || error instanceof InvalidIdError) throw badRequest(error.message)
      throw error
    }
  })
}

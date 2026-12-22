import type { GetProjectChatResponse, PostProjectChatRequest, PostProjectChatResponse } from './api.js'
import { isChildTaskRole, type ChildTaskRole } from './models.js'

/** タスクの title / description の長さ上限。apps/server/src/http/routes/tasks.ts の定数と同じ値に揃える */
export const MAX_TASK_TITLE_LENGTH = 200
export const MAX_TASK_DESCRIPTION_LENGTH = 10_000

export const TASK_CHAT_ROLES = ['user', 'assistant'] as const
export type TaskChatRole = (typeof TASK_CHAT_ROLES)[number]

export interface TaskChatMessage {
  role: TaskChatRole
  content: string
}

/** `claude -p` の 1 回分のトークン使用量 */
export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
}

/** サーバが保存する相談 AI の 1 発言 */
export interface ProjectChatEntry {
  id: string
  role: TaskChatRole
  content: string
  drafts?: TaskDraft[]
  /** CLI が usage を返さないときは無い（画面は「不明」と出す） */
  usage?: TokenUsage
  createdAt: string
}

/** 親 1 つにつきの子の上限。並行実行の暴走を防ぐ */
export const MAX_DRAFT_CHILDREN = 10

/** 親の下書きにぶら下がる子。子同士の依存は持たない（独立して並行に進められるものだけを子にする） */
export interface ChildTaskDraft {
  title: string
  description: string
  role: ChildTaskRole
}

/**
 * AI が提案するタスクの下書き。作成はユーザーが選んで確定する。
 * children がある下書きは親（coordinator）で、子は 1 階層だけ。無ければ通常のタスク
 */
export interface TaskDraft {
  title: string
  description: string
  children?: ChildTaskDraft[]
}

export const AI_CONTEXT_STATUSES = ['missing', 'generating', 'ready'] as const
export type AiContextStatus = (typeof AI_CONTEXT_STATUSES)[number]

export interface AiProjectContext {
  overview: string
  /** 生成時刻（ISO 8601）。手書きのみで生成されていないときは無い */
  generatedAt?: string
  /** 生成時点の HEAD。変化したら再生成の対象になる */
  headSha?: string
  /** 手で編集済みか。true の間は自動再生成で上書きしない */
  edited: boolean
  status: AiContextStatus
}

export interface AiRole {
  id: string
  name: string
  content: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string'
}

export function isTaskChatMessage(value: unknown): value is TaskChatMessage {
  return (
    isRecord(value) &&
    (TASK_CHAT_ROLES as readonly unknown[]).includes(value.role) &&
    typeof value.content === 'string'
  )
}

function hasValidTitleAndDescription(value: Record<string, unknown>): boolean {
  return (
    typeof value.title === 'string' &&
    value.title.length > 0 &&
    value.title.length <= MAX_TASK_TITLE_LENGTH &&
    typeof value.description === 'string' &&
    value.description.length <= MAX_TASK_DESCRIPTION_LENGTH
  )
}

export function isChildTaskDraft(value: unknown): value is ChildTaskDraft {
  // 子の入れ子は許さない（children を持つ子は弾く）
  return isRecord(value) && hasValidTitleAndDescription(value) && isChildTaskRole(value.role) && !('children' in value)
}

/** 長さ上限まで検証する。title は空でないこと。children は省略可（あれば 1〜MAX_DRAFT_CHILDREN 件） */
export function isTaskDraft(value: unknown): value is TaskDraft {
  if (!isRecord(value) || !hasValidTitleAndDescription(value)) return false
  if (value.children === undefined) return true
  return (
    Array.isArray(value.children) &&
    value.children.length >= 1 &&
    value.children.length <= MAX_DRAFT_CHILDREN &&
    value.children.every(isChildTaskDraft)
  )
}

const isTokenCount = (value: unknown): boolean => Number.isInteger(value) && (value as number) >= 0

export function isTokenUsage(value: unknown): value is TokenUsage {
  return (
    isRecord(value) &&
    isTokenCount(value.inputTokens) &&
    isTokenCount(value.outputTokens) &&
    isTokenCount(value.cacheReadTokens) &&
    isTokenCount(value.cacheCreationTokens)
  )
}

export function isProjectChatEntry(value: unknown): value is ProjectChatEntry {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    isTaskChatMessage(value) &&
    typeof value.createdAt === 'string' &&
    (value.drafts === undefined || (Array.isArray(value.drafts) && value.drafts.every(isTaskDraft))) &&
    (value.usage === undefined || isTokenUsage(value.usage))
  )
}

export function isGetProjectChatResponse(value: unknown): value is GetProjectChatResponse {
  return (
    isRecord(value) &&
    Array.isArray(value.entries) &&
    value.entries.every(isProjectChatEntry) &&
    isTokenCount(value.totalTokens)
  )
}

export function isPostProjectChatRequest(value: unknown): value is PostProjectChatRequest {
  return (
    isRecord(value) &&
    typeof value.presetId === 'string' &&
    value.presetId.length > 0 &&
    typeof value.content === 'string' &&
    value.content.trim().length > 0
  )
}

export function isPostProjectChatResponse(value: unknown): value is PostProjectChatResponse {
  if (!isGetProjectChatResponse(value)) return false
  const [user, assistant] = value.entries
  return value.entries.length === 2 && user?.role === 'user' && assistant?.role === 'assistant'
}

export function isAiRole(value: unknown): value is AiRole {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.content === 'string'
  )
}

export function isAiProjectContext(value: unknown): value is AiProjectContext {
  return (
    isRecord(value) &&
    typeof value.overview === 'string' &&
    isOptionalString(value.generatedAt) &&
    isOptionalString(value.headSha) &&
    typeof value.edited === 'boolean' &&
    (AI_CONTEXT_STATUSES as readonly unknown[]).includes(value.status)
  )
}

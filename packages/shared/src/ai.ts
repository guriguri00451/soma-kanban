/** タスクの title / description の長さ上限。apps/server/src/http/routes/tasks.ts の定数と同じ値に揃える */
export const MAX_TASK_TITLE_LENGTH = 200
export const MAX_TASK_DESCRIPTION_LENGTH = 10_000

export const TASK_CHAT_ROLES = ['user', 'assistant'] as const
export type TaskChatRole = (typeof TASK_CHAT_ROLES)[number]

export interface TaskChatMessage {
  role: TaskChatRole
  content: string
}

/** AI が提案するタスクの下書き。作成はユーザーが選んで確定する */
export interface TaskDraft {
  title: string
  description: string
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

/** 長さ上限まで検証する。title は空でないこと */
export function isTaskDraft(value: unknown): value is TaskDraft {
  return (
    isRecord(value) &&
    typeof value.title === 'string' &&
    value.title.length > 0 &&
    value.title.length <= MAX_TASK_TITLE_LENGTH &&
    typeof value.description === 'string' &&
    value.description.length <= MAX_TASK_DESCRIPTION_LENGTH
  )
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

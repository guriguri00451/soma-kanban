import { PTY_SIZE_MAX, PTY_SIZE_MIN, TASK_PROGRESS_MAX_LENGTH } from './constants.js'
import type { Media, Session, Task, TaskColumn } from './models.js'
import type { PlayState } from './api.js'

export const WS_PATH = '/ws'

export type NotifyLevel = 'info' | 'success' | 'warning' | 'error'

export type ServerMessage =
  | { type: 'pty:data'; sessionId: string; data: string }
  | { type: 'session:status'; session: Session }
  | { type: 'task:moved'; taskId: string; column: TaskColumn; order: number }
  | {
      type: 'task:progress'
      taskId: string
      line: string
      /** 一行の出どころのセッション。承認ボタンの送信先と一致するときだけ承認に使える */
      sessionId?: string
      /** 末尾が許可ダイアログ（質問行 + 番号付き選択肢の「1. Yes」）と確認できたとき true */
      permission?: boolean
    }
  | { type: 'media:added'; media: Media }
  | { type: 'task:updated'; task: Task }
  | { type: 'play:state'; play: PlayState }
  | { type: 'notify'; title: string; body: string; level: NotifyLevel; taskId?: string }

export type ClientMessage =
  | { type: 'pty:input'; sessionId: string; data: string }
  | { type: 'pty:resize'; sessionId: string; cols: number; rows: number }
  | { type: 'pty:subscribe'; sessionId: string }
  | { type: 'pty:unsubscribe'; sessionId: string }

const COLUMN_IDS: readonly string[] = ['todo', 'in_progress', 'review', 'done']
const SESSION_STATUSES: readonly string[] = ['starting', 'running', 'waiting', 'exited', 'orphaned']
const PLAY_STATUSES: readonly string[] = ['stopped', 'starting', 'ready', 'failed']
const NOTIFY_LEVELS: readonly string[] = ['info', 'success', 'warning', 'error']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const isString = (value: unknown): value is string => typeof value === 'string'
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean'
const isOptional = (value: unknown, check: (v: unknown) => boolean): boolean =>
  value === undefined || check(value)
const isNonNegativeInt = (value: unknown): boolean =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0
const isPtySize = (value: unknown): boolean =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= PTY_SIZE_MIN &&
  value <= PTY_SIZE_MAX
const isOneOf = (allowed: readonly string[]) => (value: unknown) =>
  typeof value === 'string' && allowed.includes(value)

function isSession(value: unknown): boolean {
  if (!isRecord(value)) return false
  if (!isString(value.id) || !isString(value.taskId) || !isString(value.presetId)) return false
  if (!isOneOf(SESSION_STATUSES)(value.status) || !isString(value.startedAt)) return false
  if (!isOptional(value.pid, isNonNegativeInt) || !isOptional(value.endedAt, isString)) return false
  // exitCode は exited のときだけ入る
  return value.status === 'exited'
    ? typeof value.exitCode === 'number' && Number.isInteger(value.exitCode)
    : value.exitCode === undefined
}

function isMedia(value: unknown): boolean {
  return (
    isRecord(value) &&
    isString(value.id) &&
    isString(value.taskId) &&
    isOptional(value.sessionId, isString) &&
    isOneOf(['image', 'video'])(value.kind) &&
    isOneOf(['capture', 'agent'])(value.source) &&
    isString(value.path) &&
    isString(value.createdAt)
  )
}

function isPlayState(value: unknown): boolean {
  return (
    isRecord(value) &&
    isString(value.taskId) &&
    isOneOf(PLAY_STATUSES)(value.status) &&
    isOptional(value.url, isString) &&
    isOptional(value.port, isPortLike)
  )
}

// ポートは 1〜65535 の整数
function isPortLike(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535
}

export function isServerMessage(value: unknown): value is ServerMessage {
  if (!isRecord(value)) return false
  switch (value.type) {
    case 'pty:data':
      return isString(value.sessionId) && isString(value.data)
    case 'session:status':
      return isSession(value.session)
    case 'task:moved':
      return (
        isString(value.taskId) && isOneOf(COLUMN_IDS)(value.column) && isNonNegativeInt(value.order)
      )
    case 'task:progress':
      // 空文字は「進捗なし」のクリアとして有効
      return (
        isString(value.taskId) &&
        isString(value.line) &&
        value.line.length <= TASK_PROGRESS_MAX_LENGTH &&
        isOptional(value.sessionId, isString) &&
        isOptional(value.permission, isBoolean)
      )
    case 'media:added':
      return isMedia(value.media)
    case 'task:updated':
      return isRecord(value.task) && isString(value.task.id) && isString(value.task.projectId)
    case 'play:state':
      return isPlayState(value.play)
    case 'notify':
      return (
        isString(value.title) &&
        isString(value.body) &&
        isOneOf(NOTIFY_LEVELS)(value.level) &&
        isOptional(value.taskId, isString)
      )
    default:
      return false
  }
}

export function isClientMessage(value: unknown): value is ClientMessage {
  if (!isRecord(value)) return false
  switch (value.type) {
    case 'pty:input':
      return isString(value.sessionId) && isString(value.data)
    case 'pty:resize':
      return isString(value.sessionId) && isPtySize(value.cols) && isPtySize(value.rows)
    case 'pty:subscribe':
    case 'pty:unsubscribe':
      return isString(value.sessionId)
    default:
      return false
  }
}

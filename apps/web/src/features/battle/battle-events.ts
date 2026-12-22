import { COLUMNS, type Session, type Task, type TaskColumn } from '@soma-kanban/shared'

export interface BattleSnapshot {
  tasks: Map<string, { projectId: string; title: string; column: TaskColumn }>
  sessions: Map<string, SessionView>
}

export type BattleEvent =
  | { kind: 'task-moved'; taskId: string; to: TaskColumn }
  | { kind: 'session-started'; sessionId: string; taskId: string }
  | { kind: 'session-waiting'; sessionId: string; taskId: string }
  | { kind: 'session-cleared'; sessionId: string; taskId: string }
  | { kind: 'session-failed'; sessionId: string; taskId: string }

export function takeSnapshot(tasks: readonly Task[], sessions: readonly Session[]): BattleSnapshot {
  return {
    tasks: new Map(tasks.map((task) => [task.id, { projectId: task.projectId, title: task.title, column: task.column }])),
    sessions: new Map(sessions.map((session) => [session.id, { taskId: session.taskId, status: session.status, exitCode: session.exitCode }])),
  }
}

type SessionView = { taskId: string; status: Session['status']; exitCode?: number }

/** 状態が変わった瞬間だけを返す。同じ状態が続いている間は何も出さない */
function sessionEventOf(sessionId: string, before: SessionView | undefined, after: SessionView): BattleEvent | undefined {
  const base = { sessionId, taskId: after.taskId }
  if (before?.status === after.status && before.exitCode === after.exitCode) return undefined
  switch (after.status) {
    case 'starting':
    case 'running':
      // waiting から running へ戻ったのは「再開」なので、起動のメッセージは出さない
      return before === undefined || before.status === 'exited' || before.status === 'orphaned' ? { kind: 'session-started', ...base } : undefined
    case 'waiting':
      return { kind: 'session-waiting', ...base }
    case 'exited':
      return after.exitCode === 0 ? { kind: 'session-cleared', ...base } : { kind: 'session-failed', ...base }
    case 'orphaned':
      return { kind: 'session-failed', ...base }
  }
}

export function diffSnapshots(before: BattleSnapshot, after: BattleSnapshot): BattleEvent[] {
  const events: BattleEvent[] = []
  for (const [taskId, task] of after.tasks) {
    const previous = before.tasks.get(taskId)
    if (previous && previous.column !== task.column) events.push({ kind: 'task-moved', taskId, to: task.column })
  }
  for (const [sessionId, session] of after.sessions) {
    const event = sessionEventOf(sessionId, before.sessions.get(sessionId), session)
    if (event) events.push(event)
  }
  return events
}

export interface MessageContext {
  titleOf: (taskId: string) => string | undefined
  /** そのセッションを担当するキャラ名。見つからなければ汎用の呼び名を使う */
  nameOf: (sessionId: string) => string | undefined
}

const FALLBACK_TITLE = 'てき'
const FALLBACK_NAME = 'なかま'

const columnLabelOf = (column: TaskColumn): string => COLUMNS.find((entry) => entry.id === column)?.label ?? column

/** 固定の文から作る。キャラごとのセリフに差し替えるのは Phase 3 */
export function describeEvent(event: BattleEvent, context: MessageContext): string {
  const title = context.titleOf(event.taskId) ?? FALLBACK_TITLE
  if (event.kind === 'task-moved') {
    return event.to === 'done' ? `${title}を たおした！` : `${title}は ${columnLabelOf(event.to)}へ うつった！`
  }
  const name = context.nameOf(event.sessionId) ?? FALLBACK_NAME
  switch (event.kind) {
    case 'session-started':
      return `${name}は ${title}に こうげきを しかけた！`
    case 'session-waiting':
      return `${name}は ${title}で 指示を まっている…`
    case 'session-cleared':
      return `${name}は ${title}との たたかいに しょうりした！`
    case 'session-failed':
      return `${name}は ${title}との たたかいで たおれてしまった…`
  }
}

/** 1 文字ずつ送る表示用。サロゲートペアを割らないよう、コードポイント単位で数える */
export function typedText(text: string, visibleCount: number): string {
  return Array.from(text).slice(0, Math.max(0, visibleCount)).join('')
}

export const textLength = (text: string): number => Array.from(text).length

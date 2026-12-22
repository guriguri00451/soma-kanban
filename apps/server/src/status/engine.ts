import {
  DEFAULT_IDLE_MS, aggregateSessionStatus,
  type AggregateSessionStatus, type HookEvent, type Session, type TaskColumn,
} from '@soma-kanban/shared'
import type { Store } from '../store/index.js'
import { lastMeaningfulLine } from './ansi.js'
import type { Notifier } from './notifier.js'
import { isPermissionDialog, ProgressThrottle, runningProgressLine, waitingProgressLine, type ProgressUpdate } from './progress.js'

export interface SessionSource {
  onOutput(listener: (sessionId: string, data: string) => void): () => void
  onStatus(listener: (session: Session) => void): () => void
  markStatus(sessionId: string, status: 'running' | 'waiting'): Session
}

export interface StatusEngineOptions {
  store: Store
  sessions: SessionSource
  notifier: Notifier
  idleMs?: number
  promptPattern?: RegExp
}

export interface TaskMovedEvent { taskId: string; column: TaskColumn; order: number }
export interface TaskProgressEvent extends ProgressUpdate { taskId: string }

const TAIL_LIMIT = 4096
const NOTICE_DEDUPE_MS = 3000
const DEFAULT_PROMPT_PATTERN = /[?:>$%#❯›»]\s*$|\(y\/n\)|\[Y\/n\]|\[y\/N\]|\(yes\/no\)/i
const LIVE_STATUSES: ReadonlyArray<Session['status']> = ['starting', 'running', 'waiting']

interface SessionState {
  tail: string
  timer?: ReturnType<typeof setTimeout>
  /** 一度でも hook が来たセッション。以後ヒューリスティックは使わない */
  isHookDriven: boolean
}

type NoticeKind = 'waiting' | 'done' | 'failed'

export class StatusEngine {
  private readonly store: Store
  private readonly sessions: SessionSource
  private readonly notifier: Notifier
  private readonly idleMs: number
  private readonly promptPattern: RegExp
  private readonly states = new Map<string, SessionState>()
  private readonly lastSessionStatus = new Map<string, Session['status']>()
  private readonly lastAggregate = new Map<string, AggregateSessionStatus>()
  private readonly lastNoticeAt = new Map<string, number>()
  private readonly movedListeners = new Set<(e: TaskMovedEvent) => void>()
  private readonly progressListeners = new Set<(e: TaskProgressEvent) => void>()
  private readonly progress = new ProgressThrottle((taskId, update) => {
    for (const listener of [...this.progressListeners]) listener({ taskId, ...update })
  })
  private unsubscribers: Array<() => void> = []

  constructor(options: StatusEngineOptions) {
    this.store = options.store
    this.sessions = options.sessions
    this.notifier = options.notifier
    this.idleMs = options.idleMs ?? DEFAULT_IDLE_MS
    this.promptPattern = options.promptPattern ?? DEFAULT_PROMPT_PATTERN
  }

  start(): void {
    if (this.unsubscribers.length > 0) return
    this.unsubscribers = [
      this.sessions.onOutput((sessionId, data) => this.handleOutput(sessionId, data)),
      this.sessions.onStatus((session) => this.handleStatus(session)),
    ]
  }

  stop(): void {
    for (const unsubscribe of this.unsubscribers) unsubscribe()
    this.unsubscribers = []
    for (const state of this.states.values()) clearTimeout(state.timer)
    this.states.clear()
    this.progress.dispose()
  }

  onTaskProgress(listener: (e: TaskProgressEvent) => void): () => void {
    this.progressListeners.add(listener)
    return () => void this.progressListeners.delete(listener)
  }

  onTaskMoved(listener: (e: TaskMovedEvent) => void): () => void {
    this.movedListeners.add(listener)
    return () => void this.movedListeners.delete(listener)
  }

  handleHook(event: HookEvent, sessionId: string): void {
    const status = this.currentStatus(sessionId)
    if (!status || !LIVE_STATUSES.includes(status)) return
    const state = this.stateFor(sessionId)
    state.isHookDriven = true
    clearTimeout(state.timer)
    state.timer = undefined
    // stop / notification はどちらも「ユーザーの入力を待っている」
    if (event === 'stop' || event === 'notification') this.setStatus(sessionId, 'waiting')
  }

  noteUserInput(sessionId: string): void {
    // hook 駆動でないセッションは、入力に反応した出力で自然に running へ戻る
    if (this.states.get(sessionId)?.isHookDriven) this.setStatus(sessionId, 'running')
  }

  private stateFor(sessionId: string): SessionState {
    let state = this.states.get(sessionId)
    if (!state) {
      state = { tail: '', isHookDriven: false }
      this.states.set(sessionId, state)
    }
    return state
  }

  private currentStatus(sessionId: string): Session['status'] | undefined {
    return this.store.sessions.get(sessionId)?.status
  }

  private setStatus(sessionId: string, status: 'running' | 'waiting'): void {
    const current = this.currentStatus(sessionId)
    if (!current || !LIVE_STATUSES.includes(current) || current === status) return
    this.sessions.markStatus(sessionId, status)
  }

  private handleOutput(sessionId: string, data: string): void {
    const status = this.currentStatus(sessionId)
    if (!status || !LIVE_STATUSES.includes(status)) return
    const state = this.stateFor(sessionId)
    // hook 駆動でも進捗の一行は出力から作るので、tail は常に溜める
    state.tail = (state.tail + data).slice(-TAIL_LIMIT)
    this.reportProgress(sessionId, status)
    if (state.isHookDriven) return
    if (status === 'waiting') this.setStatus(sessionId, 'running')
    clearTimeout(state.timer)
    state.timer = setTimeout(() => this.handleIdle(sessionId), this.idleMs)
  }

  private reportProgress(sessionId: string, status: Session['status']): void {
    const taskId = this.store.sessions.get(sessionId)?.taskId
    const tail = this.states.get(sessionId)?.tail
    if (!taskId || tail === undefined) return
    const line = status === 'waiting' ? waitingProgressLine(tail) : runningProgressLine(tail)
    // 制御文字だけの出力で、直前の意味のある一行を空で上書きしない
    if (line === '') return
    // タスクの一行は最後に出力したセッションのもの。出どころを付けて、別セッションへの承認を web が弾けるようにする
    const update: ProgressUpdate = { line, sessionId }
    if (status === 'waiting' && isPermissionDialog(tail)) update.permission = true
    this.progress.push(taskId, update)
  }

  private handleIdle(sessionId: string): void {
    const state = this.states.get(sessionId)
    if (!state || state.isHookDriven) return
    state.timer = undefined
    // 出力が止まっただけの重い処理を入力待ちと誤判定しないため、末尾がプロンプトらしいときだけ
    if (this.promptPattern.test(lastMeaningfulLine(state.tail))) this.setStatus(sessionId, 'waiting')
  }

  private handleStatus(session: Session): void {
    const previous = this.lastSessionStatus.get(session.id)
    if (session.status === 'exited' || session.status === 'orphaned') {
      this.dropSession(session.id)
    } else {
      this.lastSessionStatus.set(session.id, session.status)
    }
    if (session.status === 'waiting' && previous !== 'waiting') {
      this.notifyOnce(session, 'waiting')
    }
    if (session.status === 'waiting' && previous !== 'waiting') this.reportProgress(session.id, 'waiting')
    this.handleAggregate(session)
  }

  private dropSession(sessionId: string): void {
    clearTimeout(this.states.get(sessionId)?.timer)
    this.states.delete(sessionId)
    this.lastSessionStatus.delete(sessionId)
  }

  private handleAggregate(trigger: Session): void {
    const aggregate = aggregateSessionStatus(this.store.sessions.list({ taskId: trigger.taskId }))
    const previous = this.lastAggregate.get(trigger.taskId) ?? 'none'
    this.lastAggregate.set(trigger.taskId, aggregate)
    // セッションが無い・終わったタスクに古い一行を残さない
    if (aggregate === 'exited' || aggregate === 'failed' || aggregate === 'none') this.progress.clear(trigger.taskId)
    if (aggregate === previous) return

    if (aggregate === 'exited') this.notifyOnce(trigger, 'done')
    if (aggregate === 'failed') this.notifyOnce(trigger, 'failed')

    const task = this.store.tasks.get(trigger.taskId)
    if (!task) return
    if (task.manualOverride) {
      // 同じ列・同じ順序で manual:false にするだけ。手動配置は最初の1回の変化では上書きしない
      this.store.tasks.move(task.id, task.column, task.order, { manual: false })
      return
    }
    const target = this.autoMoveTarget(aggregate, task.column)
    if (!target || task.column === target) return
    const moved = this.store.tasks.move(task.id, target, Number.MAX_SAFE_INTEGER, { manual: false })
    if (!moved) return
    const event = { taskId: moved.id, column: moved.column, order: moved.order }
    for (const listener of [...this.movedListeners]) listener(event)
  }

  private autoMoveTarget(aggregate: AggregateSessionStatus, current: TaskColumn): TaskColumn | undefined {
    if (aggregate === 'running') return 'in_progress'
    if (aggregate === 'exited') return 'review'
    // 対話セッションは完了しても終了せず入力待ちになる。作業中の列にあるときだけ review へ送り、
    // done など別の列にあるタスクを入力待ちだけで引き戻さない
    if (aggregate === 'waiting' && current === 'in_progress') return 'review'
    return undefined
  }

  private notifyOnce(session: Session, kind: NoticeKind): void {
    const key = `${session.id}:${kind}`
    const nowMs = Date.now()
    const last = this.lastNoticeAt.get(key)
    if (last !== undefined && nowMs - last < NOTICE_DEDUPE_MS) return
    this.lastNoticeAt.set(key, nowMs)
    // 古いキーが溜まり続けないよう、期限切れを掃除する
    for (const [oldKey, at] of this.lastNoticeAt) {
      if (nowMs - at >= NOTICE_DEDUPE_MS) this.lastNoticeAt.delete(oldKey)
    }
    const taskTitle = this.store.tasks.get(session.taskId)?.title ?? session.taskId
    const taskId = session.taskId
    if (kind === 'waiting') this.notifier.notify({ title: '入力待ち', body: taskTitle, level: 'warning', taskId })
    else if (kind === 'done') this.notifier.notify({ title: '完了', body: taskTitle, level: 'success', taskId })
    else this.notifier.notify({ title: 'エラー終了', body: taskTitle, level: 'error', taskId })
  }
}

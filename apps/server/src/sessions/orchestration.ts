import type {
  ChildTaskStatus, CreateChildTaskRequest, GetTaskPlanResponse, ListChildTasksResponse, MergeChildOutcome, MergeChildrenResponse,
  OrchestrationSettings, OrchestrationState, SendChildFeedbackResponse, Task, TaskRole, UpdateTaskPlanResponse,
} from '@soma-kanban/shared'
import { isValidWorkName, PlanSectionError, readPlanSection, writePlanSection } from '@soma-kanban/shared'
import { GitError, taskBranchName, type IntegrationService, type WorktreeService } from '../git/index.js'
import type { Store } from '../store/index.js'
import { SessionLaunchError, startSessionAndWaitUntilReady, type LaunchTiming } from './launch.js'
import type { SessionManager } from './manager.js'
import { flattenForTerminal } from './terminal-text.js'

/** 同時に動かせる子の上限。AI の暴走・費用の増大をサーバ側で止める */
export const MAX_CONCURRENT_CHILDREN = 3
/** blocked の子がこの数に達したら、親には新しい作業を足させず停止と報告を促す */
export const BLOCKED_CHILDREN_STOP_THRESHOLD = 3

const OUTPUT_TAIL_BYTES = 4000
const MAX_FEEDBACK_CHARS = 4000
const MAX_BRIEF_CHARS = 4000
const LIVE_STATUSES: readonly string[] = ['starting', 'running', 'waiting']
const NON_MERGEABLE_STATES: readonly OrchestrationState[] = ['merged', 'failed']
/** 概要（description）の上限。PATCH /api/tasks/:id と同じ値にして、計画を書いた概要を人が保存できなくなるのを防ぐ */
export const MAX_DESCRIPTION_CHARS = 10_000

export type OrchestrationErrorKind = 'bad_request' | 'forbidden' | 'not_found' | 'conflict' | 'git_error' | 'session_not_running'

export class OrchestrationError extends Error {
  override name = 'OrchestrationError'
  constructor(readonly kind: OrchestrationErrorKind, message: string) {
    super(message)
  }
}

const LAUNCH_FAILURES: Record<SessionLaunchError['failure'], string> = {
  start_failed: 'セッションを起動できませんでした',
  exited: '起動したセッションがすぐに終了しました',
  timeout: '起動したセッションの準備が時間内に整いませんでした',
}

export interface OrchestrationOptions {
  store: Store
  sessions: Pick<SessionManager, 'write' | 'start' | 'stop' | 'subscribe'>
  worktrees: WorktreeService
  integration: IntegrationService
  /** 差し戻し・指示の送信後に呼ぶ（WS の入力と同じく StatusEngine.noteUserInput） */
  noteUserInput?: (sessionId: string) => void
  launchTiming?: LaunchTiming
  /** 役割ごとのモデル指定の取得元。無ければ指定なし（プリセットのまま） */
  orchestrationSettings?: { get(): Promise<OrchestrationSettings> }
}

export class OrchestrationService {
  /** 起動待ちの子。await の前に枠を押さえて、並行リクエストで上限を超えないようにする */
  private readonly launching = new Map<string, Set<string>>()

  constructor(private readonly options: OrchestrationOptions) {}

  /** 親として操作できるタスクか。子がさらに子を持つ入れ子は認めない */
  requireParent(parentId: string): Task {
    const parent = this.options.store.tasks.get(parentId)
    if (!parent) throw new OrchestrationError('not_found', '親タスクが見つかりません')
    if (parent.parentId !== undefined) throw new OrchestrationError('forbidden', '子タスクは親になれません')
    return parent
  }

  /** hook トークンで認証されたセッションが、この親タスクのものか */
  isSessionOfTask(sessionId: string, taskId: string): boolean {
    return this.options.store.sessions.get(sessionId)?.taskId === taskId
  }

  /** 他人の子は存在を伏せずに拒否する（親は自分の子の ID しか知らないはずなので forbidden で足りる） */
  requireOwnChild(parentId: string, childId: string): Task {
    const child = this.options.store.tasks.get(childId)
    if (!child) throw new OrchestrationError('not_found', '子タスクが見つかりません')
    if (child.parentId !== parentId) throw new OrchestrationError('forbidden', '他の親の子タスクは操作できません')
    return child
  }

  async createChild(parentId: string, input: CreateChildTaskRequest & { presetId?: string }): Promise<Task> {
    const { store, worktrees } = this.options
    const parent = this.requireParent(parentId)
    this.assertNotStopped(parentId)
    const project = store.projects.get(parent.projectId)
    if (!project) throw new OrchestrationError('not_found', 'プロジェクトが見つかりません')
    if (input.presetId !== undefined && !store.presets.get(input.presetId)) {
      throw new OrchestrationError('not_found', 'プリセットが見つかりません')
    }

    const task = store.tasks.create({
      projectId: parent.projectId, title: input.title, description: input.description ?? '',
      parentId, role: input.role, orchestrationState: 'pending',
    })
    // 起動する子だけ枠を使う。枠の確認と確保の間に await を挟まない
    const release = input.presetId === undefined ? undefined : this.reserveSlot(parentId, task.id, () => store.tasks.delete(task.id))

    try {
      let current = task
      if (input.createWorktree ?? true) {
        try {
          const worktree = await worktrees.create({ projectPath: project.path, projectName: project.name, branch: taskBranchName(input.title, task.id), sharedFiles: project.sharedFiles })
          current = store.tasks.update(task.id, { branch: worktree.branch, worktreePath: worktree.worktreePath }) ?? task
        } catch (error) {
          store.tasks.delete(task.id)
          throw new OrchestrationError('git_error', `worktree の作成に失敗しました: ${firstLine(error)}`)
        }
      }
      if (input.presetId === undefined) return current
      return await this.launchChild(current, input.presetId, input.role)
    } finally {
      release?.()
    }
  }

  listChildren(parentId: string): ListChildTasksResponse {
    const { store } = this.options
    const parent = this.requireParent(parentId)
    const children: ChildTaskStatus[] = store.tasks.listChildren(parentId).map((task) => {
      const latestSession = store.sessions.list({ taskId: task.id }).at(-1)
      const outputTail = latestSession ? store.logs.tail(latestSession.id, OUTPUT_TAIL_BYTES) : undefined
      return { task, ...(latestSession && { latestSession }), ...(outputTail !== undefined && outputTail !== '' && { outputTail }) }
    })
    return { parent: this.syncParentState(parent), children }
  }

  /** 親の計画欄。人が編集ダイアログで直した内容も、ここから読めば反映される */
  readPlan(parentId: string): GetTaskPlanResponse {
    const parent = this.requireParent(parentId)
    return { plan: withPlanErrors(() => readPlanSection(parent.description)) }
  }

  /** 概要のうち計画欄だけを書き換える。依頼文や人のメモ（目印の外）は変えない */
  writePlan(parentId: string, plan: string): UpdateTaskPlanResponse {
    const parent = this.requireParent(parentId)
    const description = withPlanErrors(() => writePlanSection(parent.description, plan))
    if (description.length > MAX_DESCRIPTION_CHARS) {
      throw new OrchestrationError('bad_request', `計画を書き込むと概要が ${MAX_DESCRIPTION_CHARS} 文字を超えます。計画を短くしてください`)
    }
    const task = this.options.store.tasks.update(parentId, { description })
    if (!task) throw new OrchestrationError('not_found', '親タスクが見つかりません')
    return { task, plan: plan.trim() }
  }

  async sendFeedback(parentId: string, childId: string, message: string): Promise<SendChildFeedbackResponse> {
    const { store, sessions, noteUserInput } = this.options
    this.requireParent(parentId)
    const child = this.requireOwnChild(parentId, childId)
    this.assertNotStopped(parentId)
    if (child.orchestrationState === 'merged') throw new OrchestrationError('conflict', 'マージ済みの子には差し戻せません')
    const text = flattenForTerminal(message, MAX_FEEDBACK_CHARS)
    if (text === '') throw new OrchestrationError('bad_request', 'message が空です')

    let sessionId = this.liveSessionId(child.id)
    let startedSessionId: string | undefined
    if (sessionId === undefined) {
      const presetId = store.sessions.list({ taskId: child.id }).at(-1)?.presetId
      if (presetId === undefined || !store.presets.get(presetId)) {
        throw new OrchestrationError('session_not_running', '実行中のセッションがなく、再起動する元のセッションもありません')
      }
      const release = this.reserveSlot(parentId, child.id)
      try {
        sessionId = await this.startReady(child.id, presetId, child.role)
      } finally {
        release()
      }
      startedSessionId = sessionId
    }
    try {
      // 末尾の \r はここで付ける 1 つだけ。本文は無害化済みなので追加の入力を含められない
      sessions.write(sessionId, `親からの差し戻し: ${text}\r`)
      noteUserInput?.(sessionId)
    } catch {
      throw new OrchestrationError('session_not_running', 'セッションへ送信できませんでした')
    }
    const task = store.tasks.update(child.id, { orchestrationState: 'rework' }) ?? child
    this.syncParentState(store.tasks.get(parentId)!)
    return { task, ...(startedSessionId && { startedSessionId }) }
  }

  async merge(parentId: string, workName: string, childIds?: string[]): Promise<MergeChildrenResponse> {
    const { store, integration } = this.options
    const parent = this.requireParent(parentId)
    if (!isValidWorkName(workName)) throw new OrchestrationError('bad_request', 'workName は小文字英数とハイフンだけ（先頭は英数）にしてください')
    const project = store.projects.get(parent.projectId)
    if (!project) throw new OrchestrationError('not_found', 'プロジェクトが見つかりません')

    // 1 件でも他人の子が混ざっていたら、何もマージせずに全体を拒否する
    const targets = childIds === undefined
      ? store.tasks.listChildren(parentId).filter((child) => !NON_MERGEABLE_STATES.includes(child.orchestrationState as OrchestrationState))
      : [...new Set(childIds)].map((childId) => this.requireOwnChild(parentId, childId))

    const skipped: MergeChildOutcome[] = []
    const sources: Array<{ childId: string; branch: string }> = []
    for (const child of targets) {
      if (child.orchestrationState === 'merged' || child.orchestrationState === 'failed') {
        skipped.push({ childId: child.id, result: 'skipped', reason: `状態が ${child.orchestrationState} のためマージしません` })
      } else if (child.branch === undefined) {
        skipped.push({ childId: child.id, result: 'skipped', reason: 'ブランチが無い（worktree 無しの）子です' })
      } else {
        sources.push({ childId: child.id, branch: child.branch })
      }
    }

    let result: Awaited<ReturnType<IntegrationService['merge']>>
    try {
      result = await integration.merge({
        projectPath: project.path, projectName: project.name, workName, baseRef: parent.branch ?? 'HEAD', sources,
      })
    } catch (error) {
      if (error instanceof RangeError) throw new OrchestrationError('bad_request', error.message)
      throw new OrchestrationError('git_error', `マージに失敗しました: ${firstLine(error)}`)
    }

    for (const outcome of result.outcomes) {
      if (outcome.result === 'merged') store.tasks.update(outcome.childId, { orchestrationState: 'merged' })
      // 衝突は推測で直さず blocked にして、人間（と親）の判断を待つ
      else if (outcome.result === 'conflict') store.tasks.update(outcome.childId, { orchestrationState: 'blocked' })
    }
    this.syncParentState(store.tasks.get(parentId)!)
    return { branch: result.branch, outcomes: [...result.outcomes, ...skipped] }
  }

  private liveSessionId(taskId: string): string | undefined {
    return this.options.store.sessions.list({ taskId }).filter((s) => LIVE_STATUSES.includes(s.status)).at(-1)?.id
  }

  private activeChildCount(parentId: string): number {
    const ids = new Set(this.launching.get(parentId) ?? [])
    for (const child of this.options.store.tasks.listChildren(parentId)) {
      if (this.liveSessionId(child.id) !== undefined) ids.add(child.id)
    }
    return ids.size
  }

  /** 上限なら拒否し、そうでなければ枠を押さえて解放関数を返す。同期処理だけで完結させること */
  private reserveSlot(parentId: string, childId: string, onRejected?: () => void): () => void {
    const isAlreadyCounted = this.launching.get(parentId)?.has(childId) === true || this.liveSessionId(childId) !== undefined
    if (!isAlreadyCounted && this.activeChildCount(parentId) >= MAX_CONCURRENT_CHILDREN) {
      onRejected?.()
      throw new OrchestrationError('conflict', `同時に動かせる子は ${MAX_CONCURRENT_CHILDREN} 体までです。いずれかが終わってから起動してください`)
    }
    const set = this.launching.get(parentId) ?? new Set<string>()
    set.add(childId)
    this.launching.set(parentId, set)
    return () => {
      set.delete(childId)
      if (set.size === 0 && this.launching.get(parentId) === set) this.launching.delete(parentId)
    }
  }

  /** blocked の子が溜まっている間は、新しい子を作らせない */
  private assertNotStopped(parentId: string): void {
    if (this.blockedChildCount(parentId) >= BLOCKED_CHILDREN_STOP_THRESHOLD) {
      throw new OrchestrationError('conflict', `blocked の子が ${BLOCKED_CHILDREN_STOP_THRESHOLD} つ以上あります。作業を止めて、人間に状況を報告してください`)
    }
  }

  private blockedChildCount(parentId: string): number {
    return this.options.store.tasks.listChildren(parentId).filter((child) => child.orchestrationState === 'blocked').length
  }

  /** 親の状態を「blocked が閾値以上なら blocked」に合わせる。閾値を下回れば blocked を解く */
  private syncParentState(parent: Task): Task {
    const { store } = this.options
    const isStopRequired = this.blockedChildCount(parent.id) >= BLOCKED_CHILDREN_STOP_THRESHOLD
    if (isStopRequired && parent.orchestrationState !== 'blocked') {
      return store.tasks.update(parent.id, { orchestrationState: 'blocked' }) ?? parent
    }
    if (!isStopRequired && parent.orchestrationState === 'blocked') {
      return store.tasks.update(parent.id, { orchestrationState: 'running' }) ?? parent
    }
    return parent
  }

  private async launchChild(child: Task, presetId: string, role: TaskRole): Promise<Task> {
    const { store, sessions, noteUserInput } = this.options
    let sessionId: string
    try {
      sessionId = await this.startReady(child.id, presetId, role)
    } catch (error) {
      store.tasks.update(child.id, { orchestrationState: 'failed' })
      throw error
    }
    const brief = flattenForTerminal(`${child.title} ${child.description}`, MAX_BRIEF_CHARS)
    sessions.write(sessionId, `${brief}\r`)
    noteUserInput?.(sessionId)
    return store.tasks.update(child.id, { orchestrationState: 'running' }) ?? child
  }

  private async startReady(taskId: string, presetId: string, role: TaskRole | undefined): Promise<string> {
    // 設定が読めなくてもモデル指定なしで起動できるので、起動自体は止めない
    const settings = await this.options.orchestrationSettings?.get().catch(() => undefined)
    // 枠に設定されたプリセットを実際に選んだときだけ当てる。親が別のプリセットを選んだ場合に、枠のモデルで上書きしない（auto-run と同じ規則）
    const slot = role === 'worker' || role === 'investigator' ? role : undefined
    const model = slot !== undefined && settings?.presets[slot] === presetId ? settings.models?.[slot] : undefined
    try {
      return (await startSessionAndWaitUntilReady(this.options.sessions, { taskId, presetId, ...(model && { model }) }, this.options.launchTiming)).id
    } catch (error) {
      if (error instanceof SessionLaunchError) throw new OrchestrationError('session_not_running', LAUNCH_FAILURES[error.failure])
      throw new OrchestrationError('session_not_running', LAUNCH_FAILURES.start_failed)
    }
  }
}

function firstLine(error: unknown): string {
  const source = error instanceof GitError ? error.stderr.trim() || error.message : error instanceof Error ? error.message : String(error)
  return (source.split('\n').find((line) => line.trim() !== '') ?? 'unknown error').replace(/(?<![\w.-])\/[^\s'"`:]*/g, '<path>').slice(0, 300)
}

/** 目印が壊れているのは人に直してもらう状態なので conflict、計画の本文に目印があるのは呼び出し側の誤りなので bad_request */
function withPlanErrors<T>(work: () => T): T {
  try {
    return work()
  } catch (error) {
    if (!(error instanceof PlanSectionError)) throw error
    throw new OrchestrationError(error.reason === 'broken_markers' ? 'conflict' : 'bad_request', error.message)
  }
}

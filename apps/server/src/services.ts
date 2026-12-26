import type { ServerMessage } from '@soma-kanban/shared'
import type { AuthContext } from './http/security/auth.js'
import { AttachmentPromptBuilder } from './attachments/delivery.js'
import { AttachmentStorage } from './attachments/storage.js'
import { createContextStore, type ContextStore } from './ai/context-store.js'
import { createRoleStore, type RoleStore } from './ai/roles.js'
import { runAgent as defaultRunAgent, type RunAgent } from './ai/runner.js'
import { GithubTaskSync } from './github/index.js'
import { createFinishService, type FinishService } from './git/finish.js'
import { createGithubCli, createIntegrationService, createWorktreeService, ensureSomaExcluded, type WorktreeService } from './git/index.js'
import { PlayService } from './play/index.js'
import { AnnotationImageStore, CaptureService, FeedbackService, MediaStorage, ReviewWatcher } from './review/index.js'
import { OrchestrationService, SessionManager, TaskAutoRunner, seedDefaultPresets, type LaunchTiming } from './sessions/index.js'
import { StatusEngine, createNotifier } from './status/index.js'
import type { Store } from './store/index.js'
import { createOrchestrationSettingsStore, type OrchestrationSettingsStore } from './store/orchestration-settings.js'

export interface EventBus {
  publish(message: ServerMessage): void
  subscribe(listener: (message: ServerMessage) => void): () => void
}

export interface AppServices {
  store: Store
  events: EventBus
  sessions: SessionManager
  status: StatusEngine
  notifier: ReturnType<typeof createNotifier>
  play: PlayService
  worktrees: WorktreeService
  finish: FinishService
  media: MediaStorage
  attachments: AttachmentStorage
  attachmentPrompts: AttachmentPromptBuilder
  feedback: FeedbackService
  annotationImages: AnnotationImageStore
  autoRun: TaskAutoRunner
  orchestration: OrchestrationService
  github: GithubTaskSync
  orchestrationSettings: OrchestrationSettingsStore
  ai: AiServices
  /** sessions → play → status → store の順に止める。何度呼んでも同じ Promise を返す */
  shutdown(): Promise<void>
}

export interface AiServices {
  runAgent: RunAgent
  contextStore: ContextStore
  roleStore: RoleStore
}

export interface CreateServicesOptions {
  store: Store
  auth: AuthContext
  serverUrl: string
  /** 既定 true。実際に通知が出るのは darwin のときだけ */
  enableMacNotification?: boolean
  /** テストで差し替える。省略時は playwright-core の Chromium */
  captureLauncher?: ConstructorParameters<typeof CaptureService>[0]['launch']
  /** テスト用。差し戻しで新しく起動したセッションの入力待ち時間 */
  feedbackLaunchTiming?: LaunchTiming
  /** テスト用。In Progress への移動で自動起動したセッションの入力待ち時間 */
  autoRunLaunchTiming?: LaunchTiming
  /** テスト用。親が起動する子・差し戻しで再起動する子の入力待ち時間 */
  orchestrationLaunchTiming?: LaunchTiming
  /** テストで差し替える。省略時は実際の gh / git を実行する（gh は設定 ON のプロジェクトでだけ呼ばれる） */
  githubRunners?: Parameters<typeof createGithubCli>[0]
  /** テストで差し替える。省略時は実 CLI を起動する実行器 */
  runAgent?: RunAgent
  /** テスト用の ReviewWatcher / CaptureService の調整 */
  reviewOptions?: ReviewLifecycleOptions
}

export interface ReviewLifecycleOptions {
  /** セッション終了後、取りこぼしの最終取り込みを待ってから unwatch するまでの猶予 */
  unwatchGraceMs?: number
  watcher?: Partial<Pick<ConstructorParameters<typeof ReviewWatcher>[0], 'stableMs' | 'rescanIntervalMs'>>
}

// 終了直前に書かれたファイルは安定待ち（watcher の stableMs=500ms）の後に取り込まれる。その分を待ってから監視を止める
const DEFAULT_UNWATCH_GRACE_MS = 2000

export function createEventBus(): EventBus {
  // 同じ関数を2回 subscribe しても、片方の解除でもう片方が消えないよう、購読ごとに箱を作る
  const subscriptions = new Set<{ listener: (message: ServerMessage) => void }>()
  const queue: ServerMessage[] = []
  let isDelivering = false

  return {
    publish(message) {
      // リスナー内の publish をその場で配信すると、後続のリスナーに届く順序が入れ替わる。
      // キューに積んで、外側の配信が終わってから順番に流す
      queue.push(message)
      if (isDelivering) return
      isDelivering = true
      try {
        for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
          for (const subscription of [...subscriptions]) {
            try {
              subscription.listener(next)
            } catch (error) {
              console.error('[events] listener failed:', error instanceof Error ? error.message : String(error))
            }
          }
        }
      } finally {
        isDelivering = false
      }
    },
    subscribe(listener) {
      const subscription = { listener }
      subscriptions.add(subscription)
      return () => void subscriptions.delete(subscription)
    },
  }
}

export function createServices(options: CreateServicesOptions): AppServices {
  const { store, auth, serverUrl, enableMacNotification = true, reviewOptions = {} } = options
  const events = createEventBus()
  // マスタートークンは渡さない（子プロセスの環境に入るのは hook 専用トークンだけ）
  const sessions = new SessionManager({ store, serverUrl, hookTokens: auth.hookTokens })
  const notifier = createNotifier({ enableMac: enableMacNotification })
  const status = new StatusEngine({ store, sessions, notifier })
  const play = new PlayService({ store })
  const worktrees = createWorktreeService()
  const finish = createFinishService()
  const media = new MediaStorage(store)
  const attachments = new AttachmentStorage(store)
  const attachmentPrompts = new AttachmentPromptBuilder(store, attachments)
  const annotationImages = new AnnotationImageStore(store)
  const feedback = new FeedbackService({ store, sessions, images: annotationImages, noteUserInput: (sessionId) => status.noteUserInput(sessionId), launchTiming: options.feedbackLaunchTiming })
  const orchestrationSettings = createOrchestrationSettingsStore(store.home)
  const autoRun = new TaskAutoRunner({
    store, sessions, orchestrationSettings, publish: (message) => events.publish(message),
    noteUserInput: (sessionId) => status.noteUserInput(sessionId), launchTiming: options.autoRunLaunchTiming,
    attachmentPrompts,
  })
  const orchestration = new OrchestrationService({
    store, sessions, worktrees, integration: createIntegrationService(),
    noteUserInput: (sessionId) => status.noteUserInput(sessionId), launchTiming: options.orchestrationLaunchTiming, orchestrationSettings,
  })
  const github = new GithubTaskSync({
    store, media, cli: createGithubCli(options.githubRunners), publish: (message) => events.publish(message),
  })
  const watcher = new ReviewWatcher({ store, storage: media, ...reviewOptions.watcher })
  const capture = new CaptureService({ store, play, storage: media, launch: options.captureLauncher })

  const ai: AiServices = {
    runAgent: options.runAgent ?? defaultRunAgent,
    contextStore: createContextStore(store.home),
    roleStore: createRoleStore(store.home),
  }

  seedDefaultPresets(store)
  sessions.recoverOnStartup()

  const unsubscribers = [
    sessions.onStatus((session) => events.publish({ type: 'session:status', session })),
    status.onTaskMoved((moved) => events.publish({ type: 'task:moved', ...moved })),
    status.onTaskProgress((progress) => events.publish({ type: 'task:progress', ...progress })),
    play.onState((state) => events.publish({ type: 'play:state', play: state })),
    notifier.onNotice((notice) => events.publish({ type: 'notify', ...notice })),
    feedback.onTaskMoved((moved) => events.publish({ type: 'task:moved', ...moved })),
    watcher.onMedia((added) => events.publish({ type: 'media:added', media: added })),
    capture.onMedia((added) => events.publish({ type: 'media:added', media: added })),
    // Chromium が無い・Play が起動しない等の撮影スキップは、画面で気づけるよう通知にする
    capture.onWarning((message) => events.publish({ type: 'notify', title: '撮影をスキップしました', body: message, level: 'warning' })),
  ]
  status.start()

  let shuttingDown: Promise<void> | undefined
  const review = wireReviewLifecycle({
    store, sessions, play, watcher, capture,
    unwatchGraceMs: reviewOptions.unwatchGraceMs ?? DEFAULT_UNWATCH_GRACE_MS,
    isShuttingDown: () => shuttingDown !== undefined,
  })
  unsubscribers.push(review.dispose)

  async function runShutdown(): Promise<void> {
    const failures: unknown[] = []
    // 途中の失敗で store が閉じないままにならないよう、各段を独立に実行して最後にまとめて報告する
    const steps: Array<() => void | Promise<void>> = [
      // セッション停止の前に止める（停止で exited が流れても、撮影や監視を始めさせないため）
      // 実行中の push / PR 作成を待ってから store を閉じる（閉じた後に結果を書こうとして失敗しないため）
      () => github.whenIdle(),
      () => review.dispose(),
      () => watcher.dispose(),
      () => capture.dispose(),
      () => sessions.shutdown(),
      () => play.shutdown(),
      () => status.stop(),
      () => unsubscribers.forEach((unsubscribe) => unsubscribe()),
      () => store.close(),
    ]
    for (const step of steps) {
      try {
        await step()
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length > 0) throw failures[0]
  }

  return {
    store, events, sessions, status, notifier, play, worktrees, finish, media, attachments, attachmentPrompts, feedback, annotationImages, autoRun, orchestration, github, orchestrationSettings, ai,
    shutdown: () => (shuttingDown ??= runShutdown()),
  }
}

interface ReviewLifecycleDeps {
  store: Store
  sessions: SessionManager
  play: PlayService
  watcher: ReviewWatcher
  capture: CaptureService
  unwatchGraceMs: number
  isShuttingDown: () => boolean
}

/**
 * セッションの開始・終了に、取り込み監視（ReviewWatcher）と撮影（CaptureService）を結びつける。
 * 監視はタスク単位なので、同じタスクの別セッションが生きている間は止めない。
 */
function wireReviewLifecycle(deps: ReviewLifecycleDeps): { dispose: () => void } {
  const { store, sessions, play, watcher, capture, unwatchGraceMs, isShuttingDown } = deps
  const liveSessionIds = new Map<string, string>() // sessionId → taskId
  const pendingUnwatch = new Map<string, NodeJS.Timeout>()

  const hasLiveSession = (taskId: string) => [...liveSessionIds.values()].includes(taskId)

  function startWatching(sessionId: string, taskId: string): void {
    const task = store.tasks.get(taskId)
    const project = task && store.projects.get(task.projectId)
    if (!task || !project) return
    const workdir = task.worktreePath ?? project.path
    clearTimeout(pendingUnwatch.get(taskId))
    pendingUnwatch.delete(taskId)
    // createWorktree: false のタスクはプロジェクト直下で動くので、先に除外しないと .soma/review が未追跡ファイルに見える。
    // 除外に失敗（git 管理外など）しても取り込み自体は動かす
    void ensureSomaExcluded(workdir)
      .catch(() => console.warn('[review] could not add .soma/ to git exclude'))
      .then(() => {
        if (!isShuttingDown() && liveSessionIds.has(sessionId)) watcher.watch(taskId, sessionId, workdir)
      })
  }

  function stopWatchingLater(taskId: string): void {
    // 終了直前に書かれたファイルを拾う最後の走査をしてから、安定待ちの分だけ猶予を置いて止める
    void watcher.rescan(taskId)
    clearTimeout(pendingUnwatch.get(taskId))
    const timer = setTimeout(() => {
      pendingUnwatch.delete(taskId)
      if (!hasLiveSession(taskId)) watcher.unwatch(taskId)
    }, unwatchGraceMs)
    timer.unref()
    pendingUnwatch.set(taskId, timer)
  }

  const unsubscribe = sessions.onStatus((session) => {
    if (isShuttingDown()) return
    const isLive = session.status === 'starting' || session.status === 'running' || session.status === 'waiting'
    if (isLive && !liveSessionIds.has(session.id)) {
      liveSessionIds.set(session.id, session.taskId)
      startWatching(session.id, session.taskId)
      return
    }
    if (isLive || !liveSessionIds.delete(session.id)) return
    stopWatchingLater(session.taskId)
    // 撮影はユーザーが起動した Play があるときだけ（起動待ちの間に止められた場合に備え、captureTask には Play を起動させない）
    if (play.get(session.taskId).status === 'ready') {
      capture.captureTask(session.taskId, session.id, { shouldStartPlay: false }).catch((error: unknown) => {
        console.error('[review] capture failed:', error instanceof Error ? error.name : 'unknown error')
      })
    }
  })

  return {
    dispose: () => {
      unsubscribe()
      for (const timer of pendingUnwatch.values()) clearTimeout(timer)
      pendingUnwatch.clear()
      liveSessionIds.clear()
    },
  }
}

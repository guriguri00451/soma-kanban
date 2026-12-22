import { installChatMock } from './mock-chat'
import { installMediaMock } from './mock-media'
import {
  isFinishMode,
  type AgentPreset,
  type AiProjectContext,
  type AiRole,
  type TaskChatMessage,
  type TaskDraft,
  type ApiErrorCode,
  type ClientMessage,
  type Project,
  type ServerMessage,
  type Session,
  type OrchestrationSettings,
  type Task,
  type TaskAttachment,
  type TaskColumn,
} from '@soma-kanban/shared'
import { addOrchestrationFixtures, createFixtures, type MockFixtures, type OrchestrationMockMode } from './fixtures'
import { placeholderImage } from './mock-attachments'
import { createMockPlay } from './mock-play'
import { installShellMock } from './mock-shell'
import { applySharedFilesPatch } from './mock-shared-files'
import { installTaskMock } from './mock-task'
import { installTaskActionsMock } from './mock-task-actions'
import { installTaskFeedbackMock } from './mock-task-feedback'
import { installTaskReviewMock } from './mock-task-review'
import { installTasksMock } from './mock-tasks'
import { createMockTerminal } from './mock-terminal'

/**
 * サーバ無しで画面を動かすためのモック。`fetch` と `WebSocket` を差し替えるので、
 * 本物の api/ws クライアントとストアがそのまま動く。開発時（?mock）とテストで使う。
 */
export interface MockServer {
  state: MockFixtures
  /** 受け取ったリクエストの履歴（`METHOD /path`）。テストで「API を呼ばなかった」ことの確認に使う */
  requests: string[]
  fetch: typeof fetch
  WebSocketImpl: typeof WebSocket
  /** 接続中の全ソケットへサーバメッセージを送る */
  emit(message: ServerMessage): void
  /** 次の 1 回だけ、`METHOD /path` が前方一致するリクエストを失敗させる */
  failNext(match: string, code: ApiErrorCode, message: string): void
}

const STATUS_BY_CODE: Record<ApiErrorCode, number> = {
  unauthorized: 401,
  forbidden: 403,
  bad_request: 400,
  not_found: 404,
  conflict: 409,
  session_not_running: 409,
  git_error: 500,
  github_error: 422,
  play_failed: 500,
  internal_error: 500,
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const errorResponse = (code: ApiErrorCode, message: string) => json(STATUS_BY_CODE[code], { error: { code, message } })

/** サーバの move と同じ意味: order は同じプロジェクトの移動先の列での挿入位置。両方の列を 0 から振り直す */
function moveTask(tasks: Task[], taskId: string, column: TaskColumn, order: number): Task | undefined {
  const moved = tasks.find((candidate) => candidate.id === taskId)
  if (!moved) return undefined
  const idsIn = (col: TaskColumn, excludeId?: string) =>
    tasks
      .filter((t) => t.projectId === moved.projectId && t.column === col && t.id !== excludeId)
      .sort((a, b) => a.order - b.order)
      .map((t) => t.id)
  const origin = moved.column
  const destination = idsIn(column, taskId)
  destination.splice(Math.max(0, Math.min(Math.trunc(order), destination.length)), 0, taskId)
  moved.column = column
  moved.manualOverride = true
  moved.updatedAt = new Date().toISOString()
  const renumber = (ids: string[]) => ids.forEach((id, index) => (tasks.find((t) => t.id === id)!.order = index))
  renumber(destination)
  if (origin !== column) renumber(idsIn(origin))
  return moved
}

const SPLIT_HINT = /分割|分けて|split|タスク/i

/** 最初の 1 回は聞き返し、「分割して」等か 2 回目以降の発言で 2 件の下書きを返す。UI の両方の経路を見るため */
function mockChatReply(messages: TaskChatMessage[]): { reply: string; drafts: TaskDraft[] } {
  const userMessages = messages.filter((message) => message.role === 'user')
  const last = userMessages[userMessages.length - 1]?.content ?? ''
  if (userMessages.length < 2 && !SPLIT_HINT.test(last)) {
    return { reply: `「${last.slice(0, 40)}」ですね。対象の画面や期待する動きを教えてください。`, drafts: [] }
  }
  return {
    reply: '2 つのタスクに分けました。作りたいものにチェックを付けてください。',
    drafts: [
      { title: 'ログイン画面の UI を作る', description: '入力欄とエラー表示を持つ画面を実装する。' },
      { title: 'ログイン API を結線する', description: '認証 API を呼び、失敗時は固定文言を出す。' },
    ],
  }
}

export interface MockServerOptions {
  /** チャット応答の待ち時間。開発時だけ送信中表示を見られるよう長くする */
  chatDelayMs?: number
  /** 子の一覧（GET /api/tasks/:id/children）の見え方。親子表示の loading / error を画面で確認するため */
  childrenMode?: 'ok' | 'loading' | 'error'
  /** 再生成が 'generating' を返し続ける GET の回数。0 なら即 ready（既存の挙動） */
  generatingPolls?: number
  /** 画像アップロードの待ち時間。「送信中」の表示を見るために開発時だけ長くする */
  attachmentUploadDelayMs?: number
  /** true のとき画像アップロードを 400 で失敗させる（エラー表示の確認用） */
  shouldFailAttachmentUpload?: boolean
}

export function createMockServer(state: MockFixtures = createFixtures(), options: MockServerOptions = {}): MockServer {
  let nextId = 1000
  const aiContexts = new Map<string, AiProjectContext>()
  let orchestrationSettings: OrchestrationSettings = { presets: { coordinator: 'preset-claude' } }
  let aiRoles: AiRole[] = [
    { id: 'engineer', name: 'エンジニア', content: '実装の観点でタスクを分ける。' },
    { id: 'designer', name: 'デザイナー', content: 'UI・見た目の観点でタスクを分ける。' },
  ]
  const githubSettings = new Map<string, { isIssueEnabled: boolean; isPrEnabled: boolean; baseBranch?: string; labels: string[] }>()
  const generatingLeft = new Map<string, number>()
  const contextOf = (projectId: string): AiProjectContext =>
    aiContexts.get(projectId) ?? { overview: '', edited: false, status: 'missing' }
  const newId = (prefix: string) => `${prefix}-${nextId++}`
  const failures: Array<{ match: string; code: ApiErrorCode; message: string }> = []
  const sockets = new Set<MockWebSocket>()
  const requests: string[] = []
  const emitMessage = (message: ServerMessage) => {
    const data = JSON.stringify(message)
    for (const socket of sockets) socket.onmessage?.({ data })
  }
  const playMock = createMockPlay(emitMessage)
  const terminal = createMockTerminal()

  class MockWebSocket {
    onopen: (() => void) | null = null
    onmessage: ((event: { data: string }) => void) | null = null
    onclose: (() => void) | null = null
    onerror: (() => void) | null = null
    readyState = 0
    constructor(readonly url: string) {
      sockets.add(this)
      // 本物と同じく、接続は非同期に完了する
      setTimeout(() => {
        this.readyState = 1
        this.onopen?.()
      }, 0)
    }
    send(raw: string): void {
      terminal.handle(JSON.parse(raw) as ClientMessage, (message) => this.onmessage?.({ data: JSON.stringify(message) }))
    }
    close(): void {
      this.readyState = 3
      sockets.delete(this)
      this.onclose?.()
    }
  }

  const readBody = async (init?: RequestInit): Promise<Record<string, unknown>> =>
    init?.body && typeof init.body === 'string' ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}

  const uploadedImages = new Map<string, Blob>()

  const editedImages = new Map<string, Blob>()
  // 元に戻すと attachment.edited が消えるので、版の数は別に覚える（サーバと同じく戻しても減らさない）
  const editRevisions = new Map<string, number>()

  function handleAttachmentEdit(method: string, attachment: TaskAttachment, init?: RequestInit): Response {
    const index = state.attachments.indexOf(attachment)
    if (method === 'PUT') {
      const content = init?.body instanceof Blob ? init.body : new Blob()
      const revision = (editRevisions.get(attachment.id) ?? 0) + 1
      editRevisions.set(attachment.id, revision)
      editedImages.set(attachment.id, content)
      const mime = content.type === 'image/jpeg' ? ('image/jpeg' as const) : ('image/png' as const)
      state.attachments[index] = { ...attachment, edited: { mime, sizeBytes: content.size, revision, editedAt: new Date().toISOString() } }
      return json(200, { attachment: state.attachments[index] })
    }
    if (method === 'DELETE') {
      editedImages.delete(attachment.id)
      const { edited: _removed, ...original } = attachment
      state.attachments[index] = original
      return json(200, { attachment: original })
    }
    return errorResponse('not_found', `モック未対応: ${method} edited`)
  }

  async function handleAttachments(
    method: string, taskId: string, attachmentId: string | undefined, sub: string | undefined, url: URL, init?: RequestInit,
  ): Promise<Response> {
    const ofTask = () => state.attachments.filter((a) => a.taskId === taskId)
    if (!state.tasks.some((t) => t.id === taskId)) return errorResponse('not_found', 'タスクが見つかりません')
    if (!attachmentId) {
      if (method === 'GET') return json(200, { attachments: ofTask() })
      if (method === 'POST') {
        if (options.attachmentUploadDelayMs) await new Promise((resolve) => setTimeout(resolve, options.attachmentUploadDelayMs))
        if (options.shouldFailAttachmentUpload) return errorResponse('bad_request', 'PNG か JPEG の画像だけ添付できます')
        if (ofTask().length >= 5) return errorResponse('conflict', '添付は 1 タスクにつき 5 枚までです')
        const content = init?.body instanceof Blob ? init.body : new Blob()
        const attachment = {
          id: newId('att'),
          taskId,
          fileName: url.searchParams.get('fileName') ?? 'image',
          mime: content.type === 'image/jpeg' ? ('image/jpeg' as const) : ('image/png' as const),
          sizeBytes: content.size,
          createdAt: new Date().toISOString(),
        }
        state.attachments.push(attachment)
        uploadedImages.set(attachment.id, content)
        return json(201, { attachment })
      }
    }
    const attachment = ofTask().find((a) => a.id === attachmentId)
    if (!attachment) return errorResponse('not_found', '添付画像が見つかりません')
    if (sub === 'edited') return handleAttachmentEdit(method, attachment, init)
    if (method === 'GET') {
      const index = state.attachments.indexOf(attachment)
      const image = (attachment.edited && editedImages.get(attachment.id)) || uploadedImages.get(attachment.id)
      return new Response(image ?? placeholderImage(index), { status: 200 })
    }
    if (method === 'DELETE') {
      state.attachments = state.attachments.filter((a) => a.id !== attachment.id)
      return new Response(null, { status: 204 })
    }
    return errorResponse('not_found', `モック未対応: ${method} ${url.pathname}`)
  }

  async function handle(method: string, url: URL, init?: RequestInit): Promise<Response> {
    const path = url.pathname
    requests.push(`${method} ${path}`)
    const failureIndex = failures.findIndex((failure) => `${method} ${path}`.startsWith(failure.match))
    if (failureIndex >= 0) {
      const failure = failures.splice(failureIndex, 1)[0]!
      return errorResponse(failure.code, failure.message)
    }

    const play = playMock.handle(method, path)
    if (play) return json(200, { play })

    const segments = path.split('/').filter(Boolean).slice(1) // 先頭の "api" を除く
    const [resource, id, action, subAction] = segments.map(decodeURIComponent)
    const body = await readBody(init)

    switch (resource) {
      case 'projects': {
        if (id && action === 'task-chat' && method === 'POST') {
          const messages = (body.messages ?? []) as TaskChatMessage[]
          if (options.chatDelayMs) await new Promise((resolve) => setTimeout(resolve, options.chatDelayMs))
          return json(200, mockChatReply(messages))
        }
        if (id && action === 'ai-context') {
          if (method === 'PUT') {
            const updated: AiProjectContext = { ...contextOf(id), overview: String(body.overview ?? ''), edited: true, status: 'ready' }
            aiContexts.set(id, updated)
            return json(200, updated)
          }
          if (method === 'POST' && subAction === 'refresh') {
            const refreshed: AiProjectContext = {
              overview: `${state.projects.find((p) => p.id === id)?.name ?? id} の概要（モック生成）`,
              generatedAt: new Date().toISOString(),
              edited: false,
              status: 'ready',
            }
            const pollsToWait = options.generatingPolls ?? 0
            if (pollsToWait > 0) {
              generatingLeft.set(id, pollsToWait)
              const generating: AiProjectContext = { ...contextOf(id), status: 'generating' }
              aiContexts.set(id, generating)
              return json(200, generating)
            }
            aiContexts.set(id, refreshed)
            return json(200, refreshed)
          }
          if (method === 'GET') {
            const left = generatingLeft.get(id) ?? 0
            if (left > 1) generatingLeft.set(id, left - 1)
            else if (left === 1) {
              generatingLeft.delete(id)
              aiContexts.set(id, {
                overview: `${state.projects.find((p) => p.id === id)?.name ?? id} の概要（モック生成）`,
                generatedAt: new Date().toISOString(),
                edited: false,
                status: 'ready',
              })
            }
            return json(200, contextOf(id))
          }
        }
        if (id && action === 'github') {
          if (method === 'PUT') {
            const settings = { isIssueEnabled: body.isIssueEnabled === true, isPrEnabled: body.isPrEnabled === true, ...(body.baseBranch ? { baseBranch: String(body.baseBranch) } : {}), labels: (body.labels ?? []) as string[] }
            githubSettings.set(id, settings)
            return json(200, { settings })
          }
          return json(200, { settings: githubSettings.get(id) ?? { isIssueEnabled: false, isPrEnabled: false, labels: [] } })
        }
        if (id === 'rescan') return json(200, { projects: state.projects })
        if (method === 'GET') return json(200, { projects: state.projects })
        if (method === 'POST') {
          const projectPath = String(body.path ?? '')
          if (projectPath === '') return errorResponse('bad_request', 'path は必須です')
          const project: Project = {
            id: newId('p'),
            name: String(body.name ?? projectPath.split('/').filter(Boolean).pop() ?? projectPath),
            path: projectPath,
            source: 'manual',
            isActive: true,
          }
          state.projects.push(project)
          return json(201, { project })
        }
        if (method === 'PATCH' && id) {
          const project = state.projects.find((p) => p.id === id)
          if (!project) return errorResponse('not_found', 'プロジェクトが見つかりません')
          if (typeof body.isActive === 'boolean') project.isActive = body.isActive
          if (isFinishMode(body.finishMode)) project.finishMode = body.finishMode
          if (!applySharedFilesPatch(project, body)) return errorResponse('bad_request', 'sharedFiles が不正です')
          return json(200, { project })
        }
        break
      }
      case 'scan-roots': {
        if (method === 'GET') return json(200, { scanRoots: state.scanRoots })
        if (method === 'POST') {
          const scanRoot = { id: newId('root'), path: String(body.path ?? '') }
          state.scanRoots.push(scanRoot)
          return json(201, { scanRoot })
        }
        if (method === 'DELETE' && id) {
          state.scanRoots = state.scanRoots.filter((root) => root.id !== id)
          return new Response(null, { status: 204 })
        }
        break
      }
      case 'worktrees': {
        if (id === 'cleanup' && method === 'POST') {
          const removed = state.tasks
            .filter((t) => t.column === 'done' && t.worktreePath !== undefined && (body.projectId === undefined || t.projectId === body.projectId))
            .map((t) => ({ taskId: t.id, worktreePath: t.worktreePath! }))
          for (const entry of removed) delete state.tasks.find((t) => t.id === entry.taskId)!.worktreePath
          return json(200, { removed, skipped: [] })
        }
        break
      }
      case 'tasks': {
        if (id && action === 'attachments') return handleAttachments(method, id, subAction, segments[4] && decodeURIComponent(segments[4]), url, init)
        if (id && action === 'github' && subAction === 'retry' && method === 'POST') {
          const target = state.tasks.find((t) => t.id === id)
          if (!target) return errorResponse('not_found', 'タスクが見つかりません')
          if (!target.githubError) return errorResponse('conflict', 'やり直す GitHub 操作はありません')
          if (target.githubError.operation === 'pr') target.prUrl = 'https://github.com/example/repo/pull/1'
          else Object.assign(target, { issueNumber: 1, issueUrl: 'https://github.com/example/repo/issues/1' })
          delete target.githubError
          return json(200, { task: target })
        }
        if (!id && method === 'GET') {
          const projectId = url.searchParams.get('projectId')
          return json(200, { tasks: state.tasks.filter((t) => projectId === null || t.projectId === projectId) })
        }
        if (!id && method === 'POST') {
          const title = String(body.title ?? '')
          const projectId = String(body.projectId ?? '')
          const order = state.tasks.filter((t) => t.projectId === projectId && t.column === 'todo').length
          const now = new Date().toISOString()
          const created: Task = {
            id: newId('t'),
            projectId,
            title,
            description: String(body.description ?? ''),
            column: 'todo',
            order,
            manualOverride: false,
            ...(body.createWorktree ? { branch: `task/${title.toLowerCase().replace(/\W+/g, '-')}` } : {}),
            createdAt: now,
            updatedAt: now,
          }
          state.tasks.push(created)
          return json(201, { task: created })
        }
        if (id && !action && method === 'PATCH') {
          const task = state.tasks.find((t) => t.id === id)
          if (!task) return errorResponse('not_found', `タスク ${id} が見つかりません`)
          if (typeof body.title === 'string') task.title = body.title
          if (typeof body.description === 'string') task.description = body.description
          task.updatedAt = new Date().toISOString()
          return json(200, { task })
        }
        if (id && action === 'move' && method === 'POST') {
          const moved = moveTask(state.tasks, id, body.column as TaskColumn, Number(body.order))
          return moved ? json(200, { task: moved }) : errorResponse('not_found', `タスク ${id} が見つかりません`)
        }
        if (id && action === 'children' && method === 'GET') {
          const parent = state.tasks.find((t) => t.id === id)
          if (!parent) return errorResponse('not_found', `タスク ${id} が見つかりません`)
          if (options.childrenMode === 'loading') return new Promise<Response>(() => {})
          if (options.childrenMode === 'error') return errorResponse('internal_error', '子の状態を読み取れませんでした（モック）')
          const children = state.tasks
            .filter((t) => t.parentId === id)
            .map((task) => {
              const latestSession = [...state.sessions].reverse().find((s) => s.taskId === task.id)
              return {
                task,
                ...(latestSession ? { latestSession } : {}),
                ...(task.orchestrationState === 'blocked' ? { outputTail: 'compile ok\nどちらの配色案にしますか？ (A/B) を待っています' } : {}),
              }
            })
          return json(200, { parent, children })
        }
        if (id && action === 'media') return json(200, { media: state.media.filter((m) => m.taskId === id) })
        break
      }
      case 'sessions': {
        if (method === 'GET') {
          const taskId = url.searchParams.get('taskId')
          return json(200, { sessions: state.sessions.filter((s) => taskId === null || s.taskId === taskId) })
        }
        if (method === 'POST' && !id) {
          const session: Session = {
            id: newId('s'),
            taskId: String(body.taskId),
            presetId: String(body.presetId),
            status: 'running',
            startedAt: new Date().toISOString(),
          }
          state.sessions.push(session)
          return json(201, { session })
        }
        if (method === 'POST' && action === 'stop') {
          const index = state.sessions.findIndex((s) => s.id === id)
          if (index < 0) return errorResponse('not_found', `セッション ${id} が見つかりません`)
          const stopped: Session = { ...state.sessions[index]!, status: 'exited', exitCode: 0, endedAt: new Date().toISOString() }
          state.sessions[index] = stopped
          return json(200, { session: stopped })
        }
        break
      }
      case 'ai': {
        if (id === 'roles' && method === 'GET') return json(200, { roles: aiRoles })
        if (id === 'roles' && method === 'PUT') {
          aiRoles = (body.roles ?? []) as AiRole[]
          return json(200, { roles: aiRoles })
        }
        break
      }
      case 'orchestration': {
        if (id === 'settings' && method === 'GET') return json(200, orchestrationSettings)
        if (id === 'settings' && method === 'PUT') {
          orchestrationSettings = {
            presets: (body.presets ?? {}) as OrchestrationSettings['presets'],
            ...(body.models !== undefined && { models: body.models as OrchestrationSettings['models'] }),
          }
          return json(200, orchestrationSettings)
        }
        break
      }
      case 'presets': {
        if (method === 'GET') return json(200, { presets: state.presets })
        if (method === 'POST') {
          const preset = { ...(body as Omit<AgentPreset, 'id'>), id: newId('preset') }
          state.presets.push(preset)
          return json(201, { preset })
        }
        const preset = state.presets.find((p) => p.id === id)
        if (!preset) return errorResponse('not_found', `プリセット ${id} が見つかりません`)
        if (method === 'PATCH') return json(200, { preset: Object.assign(preset, body) })
        if (method === 'DELETE') {
          state.presets = state.presets.filter((p) => p.id !== id)
          return new Response(null, { status: 204 })
        }
        break
      }
    }
    return errorResponse('not_found', `モック未対応: ${method} ${path}`)
  }

  return {
    state,
    requests,
    fetch: ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://mock.local')
      return handle((init?.method ?? 'GET').toUpperCase(), url, init)
    }) as typeof fetch,
    WebSocketImpl: MockWebSocket as unknown as typeof WebSocket,
    emit: emitMessage,
    failNext(match, code, message) {
      failures.push({ match, code, message })
    },
  }
}

/** `fetch` と `WebSocket` をモックに差し替える（開発時の `?mock` 用） */
export function installMockApi(options: MockServerOptions & { orchestration?: OrchestrationMockMode } = {}): MockServer {
  const { orchestration, ...serverOptions } = options
  const base = createFixtures()
  const withOrchestration = orchestration === undefined ? base : addOrchestrationFixtures(base)
  // empty は「子がいない親」を見るためのモード。子だけを外す
  const state = orchestration === 'empty' ? { ...withOrchestration, tasks: withOrchestration.tasks.filter((t) => t.parentId === undefined) } : withOrchestration
  const childrenMode = orchestration === 'loading' || orchestration === 'error' ? orchestration : 'ok'
  const server = createMockServer(state, { chatDelayMs: 600, childrenMode, ...serverOptions })
  globalThis.fetch = server.fetch
  globalThis.WebSocket = server.WebSocketImpl
  seedMockProgress(server)
  installMediaMock(server)
  installShellMock(server)
  installChatMock()
  installTasksMock(server)
  installTaskMock(server)
  installTaskReviewMock(server)
  installTaskActionsMock(server)
  installTaskFeedbackMock(server)
  return server
}

/** Run 画面の確認用。実行中（t-4）と許可待ち（t-5）の「今やっていること一行」を、WS 接続後に流す */
const MOCK_PROGRESS_LINES: ReadonlyArray<{ taskId: string; line: string; sessionId: string; permission?: boolean }> = [
  { taskId: 't-4', line: 'src/enemies/pattern.ts に弾幕パターンを追加しています', sessionId: 's-1' },
  { taskId: 't-5', line: 'Do you want to make this edit to src/hero.css?', sessionId: 's-2', permission: true },
]
// 接続の完了を待つ猶予。1 回で届かなくても次の回で届くよう 2 回流す（同じ値の再送は画面に影響しない）
const MOCK_PROGRESS_DELAYS_MS = [300, 1500]

function seedMockProgress(server: MockServer): void {
  for (const delay of MOCK_PROGRESS_DELAYS_MS) {
    setTimeout(() => {
      for (const progress of MOCK_PROGRESS_LINES) server.emit({ type: 'task:progress', ...progress })
    }, delay)
  }
}

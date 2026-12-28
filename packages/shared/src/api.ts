import type { AiProjectContext, AiRole, ProjectChatEntry, TaskChatMessage, TaskDraft } from './ai.js'
import type {
  AgentPreset,
  Annotation,
  FinishMode,
  Media,
  TaskAttachment,
  PlayConfig,
  Project,
  ProjectGithubSettings,
  ScanRoot,
  Session,
  SessionLog,
  Stroke,
  Task,
  TaskColumn,
} from './models.js'

export const API_PATHS = {
  projects: '/api/projects',
  project: (projectId: string) => `/api/projects/${projectId}`,
  projectsRescan: '/api/projects/rescan',
  scanRoots: '/api/scan-roots',
  scanRoot: (rootId: string) => `/api/scan-roots/${rootId}`,

  tasks: '/api/tasks',
  task: (taskId: string) => `/api/tasks/${taskId}`,
  taskMove: (taskId: string) => `/api/tasks/${taskId}/move`,
  worktreesCleanup: '/api/worktrees/cleanup',
  taskSessions: (taskId: string) => `/api/tasks/${taskId}/sessions`,
  taskMedia: (taskId: string) => `/api/tasks/${taskId}/media`,
  taskAttachments: (taskId: string) => `/api/tasks/${taskId}/attachments`,
  taskAttachment: (taskId: string, attachmentId: string) => `/api/tasks/${taskId}/attachments/${attachmentId}`,
  /** PUT で赤ペン後の画像に置き換え、DELETE で元画像に戻す */
  taskAttachmentEdited: (taskId: string, attachmentId: string) => `/api/tasks/${taskId}/attachments/${attachmentId}/edited`,

  taskChildren: (parentId: string) => `/api/tasks/${parentId}/children`,
  taskChildFeedback: (parentId: string, childId: string) => `/api/tasks/${parentId}/children/${childId}/feedback`,
  taskOrchestrationMerge: (parentId: string) => `/api/tasks/${parentId}/orchestration/merge`,
  taskFinishPreview: (taskId: string) => `/api/tasks/${taskId}/finish-preview`,
  taskFinish: (taskId: string) => `/api/tasks/${taskId}/finish`,
  taskPlan: (taskId: string) => `/api/tasks/${taskId}/plan`,
  orchestrationSettings: '/api/orchestration/settings',

  sessions: '/api/sessions',
  session: (sessionId: string) => `/api/sessions/${sessionId}`,
  sessionStop: (sessionId: string) => `/api/sessions/${sessionId}/stop`,
  sessionLogs: (sessionId: string) => `/api/sessions/${sessionId}/logs`,
  sessionAttachments: (sessionId: string) => `/api/sessions/${sessionId}/attachments`,

  presets: '/api/presets',
  preset: (presetId: string) => `/api/presets/${presetId}`,

  taskPlay: (taskId: string) => `/api/tasks/${taskId}/play`,
  taskPlayOutput: (taskId: string) => `/api/tasks/${taskId}/play/output`,
  taskPlayStop: (taskId: string) => `/api/tasks/${taskId}/play/stop`,
  projectPlayConfig: (projectId: string) => `/api/projects/${projectId}/play-config`,
  projectGithubSettings: (projectId: string) => `/api/projects/${projectId}/github`,
  taskGithubRetry: (taskId: string) => `/api/tasks/${taskId}/github/retry`,

  projectTaskChat: (projectId: string) => `/api/projects/${projectId}/task-chat`,
  projectChat: (projectId: string) => `/api/projects/${projectId}/chat`,
  projectAiContext: (projectId: string) => `/api/projects/${projectId}/ai-context`,
  projectAiContextRefresh: (projectId: string) => `/api/projects/${projectId}/ai-context/refresh`,
  aiRoles: '/api/ai/roles',

  mediaFile: (mediaId: string) => `/api/media/${mediaId}/file`,
  annotations: '/api/annotations',
  annotationImages: '/api/annotation-images',
  taskAnnotations: (taskId: string) => `/api/tasks/${taskId}/annotations`,
  taskFeedback: (taskId: string) => `/api/tasks/${taskId}/feedback`,

  hook: (event: HookEvent) => `/api/hooks/${event}`,

  authExchange: '/api/auth/exchange',
  authWsTicket: '/api/auth/ws-ticket',
} as const

// ---- 認証 ----

export interface AuthExchangeRequest {
  code: string
}
export interface AuthExchangeResponse {
  token: string
}
export interface WsTicketResponse {
  ticket: string
}

// ---- 共通 ----

export const API_ERROR_CODES = [
  'unauthorized',
  'forbidden',
  'bad_request',
  'not_found',
  'conflict',
  'session_not_running',
  'git_error',
  'github_error',
  'play_failed',
  'internal_error',
] as const
export type ApiErrorCode = (typeof API_ERROR_CODES)[number]

export interface ApiErrorBody {
  error: { code: ApiErrorCode; message: string }
}

// ---- プロジェクト ----

export type ListProjectsResponse = { projects: Project[] }
export interface CreateProjectRequest {
  path: string
  name?: string
}
export type CreateProjectResponse = { project: Project }

/** PATCH /api/projects/:id */
export interface UpdateProjectRequest {
  isActive?: boolean
  finishMode?: FinishMode
  /** 丸ごと置き換える。validateSharedFiles を通るものだけ受け付ける */
  sharedFiles?: string[]
}
export type UpdateProjectResponse = { project: Project }

export type ListScanRootsResponse = { scanRoots: ScanRoot[] }
export interface CreateScanRootRequest {
  path: string
}
export type CreateScanRootResponse = { scanRoot: ScanRoot }
/** DELETE /api/scan-roots/:id → 204 No Content */

export type RescanResponse = { projects: Project[] }

// ---- タスク ----

/** GET /api/tasks?projectId=... （省略時は全件） */
export interface ListTasksQuery {
  projectId?: string
}
export type ListTasksResponse = { tasks: Task[] }

export interface CreateTaskRequest {
  projectId: string
  /**
   * Issue 連携が ON のプロジェクトでは、GitHub の Issue URL だけを入れるとその Issue から作る
   * （題名・本文を取り込み、紐づける）。OFF のときは URL も普通の題名として扱う
   */
  title: string
  description?: string
  createWorktree: boolean
}
export type CreateTaskResponse = { task: Task }

export interface UpdateTaskRequest {
  title?: string
  description?: string
}
export type UpdateTaskResponse = { task: Task }

export interface MoveTaskRequest {
  column: TaskColumn
  order: number
}
export type MoveTaskResponse = { task: Task }
/** DELETE /api/tasks/:id → 204 No Content */

/** POST /api/worktrees/cleanup: Done のタスクの worktree を削除する（ブランチは残す） */
export interface CleanupWorktreesRequest {
  /** 省略時は全プロジェクト */
  projectId?: string
}
export interface CleanupWorktreeEntry {
  taskId: string
  worktreePath: string
}
export interface CleanupWorktreesResponse {
  removed: CleanupWorktreeEntry[]
  /** 未コミットの変更がある等で削除しなかったもの */
  skipped: Array<CleanupWorktreeEntry & { reason: string }>
  /** どのタスクからも参照されていない worktree（タスクを先に削除した等）の掃除結果 */
  orphans: {
    removed: string[]
    skipped: Array<{ worktreePath: string; reason: string }>
  }
}

// ---- セッション ----

export interface StartSessionRequest {
  taskId: string
  presetId: string
}
export type StartSessionResponse = { session: Session }
export type StopSessionResponse = { session: Session }

/** GET /api/sessions?taskId=... （省略時は全件） */
export interface ListSessionsQuery {
  taskId?: string
}
export type ListSessionsResponse = { sessions: Session[] }

/** 添付画像をセッションへ渡さなかった理由 */
export type AttachmentDeliverySkipReason =
  | 'no_attachments'
  | 'unsupported_preset'
  | 'copy_failed'
  | 'unsafe_path'

/** POST /api/sessions/:id/attachments の結果。渡せなかった場合も 200 で返し、理由を `message`（画面にそのまま出せる文言）に入れる */
export type AttachmentDelivery =
  | { status: 'delivered'; count: number }
  | { status: 'skipped'; reason: AttachmentDeliverySkipReason; message: string }
export type DeliverSessionAttachmentsResponse = { delivery: AttachmentDelivery }

/** GET /api/sessions/:id/logs?afterSeq=N（afterSeq より後ろを返す） */
export interface GetSessionLogsQuery {
  afterSeq?: number
}
export type GetSessionLogsResponse = { logs: SessionLog[] }

// ---- AgentPreset ----

export type ListPresetsResponse = { presets: AgentPreset[] }
export type CreatePresetRequest = Omit<AgentPreset, 'id'>
export type CreatePresetResponse = { preset: AgentPreset }
export type UpdatePresetRequest = Partial<Omit<AgentPreset, 'id'>>
export type UpdatePresetResponse = { preset: AgentPreset }
/** DELETE /api/presets/:id → 204 No Content */

// ---- Play ----

export type PlayStatus = 'stopped' | 'starting' | 'ready' | 'failed'

export interface PlayState {
  taskId: string
  status: PlayStatus
  url?: string
  port?: number
}

/** POST /api/tasks/:id/play（起動。起動済みなら再起動） */
export type StartPlayResponse = { play: PlayState }
export type StopPlayResponse = { play: PlayState }
/** GET /api/tasks/:id/play */
export type GetPlayStateResponse = { play: PlayState }

/** GET /api/tasks/:id/play/output（起動コマンドの出力。失敗の原因を見るために使う） */
export type GetPlayOutputResponse = { output: string }

export type GetPlayConfigResponse = { config: PlayConfig }
export type UpdatePlayConfigRequest = Omit<PlayConfig, 'projectId'>
export type UpdatePlayConfigResponse = { config: PlayConfig }

// ---- GitHub 連携 ----

/** GET /api/projects/:id/github（未設定のプロジェクトは全項目 OFF を返す） */
export type GetGithubSettingsResponse = { settings: ProjectGithubSettings }
/** PUT /api/projects/:id/github（全項目の置き換え） */
export type UpdateGithubSettingsRequest = ProjectGithubSettings
export type UpdateGithubSettingsResponse = { settings: ProjectGithubSettings }

/**
 * POST /api/tasks/:id/github/retry: 記録されている失敗（githubError）の操作をやり直す。
 * 再実行の結果も失敗なら 200 のまま、新しい githubError を載せたタスクを返す
 */
export type RetryTaskGithubResponse = { task: Task }

// ---- タスク添付画像 ----

export type ListAttachmentsResponse = { attachments: TaskAttachment[] }
export type UploadAttachmentResponse = { attachment: TaskAttachment }
export type EditAttachmentResponse = { attachment: TaskAttachment }

// ---- Media / 差し戻し ----

export type ListMediaResponse = { media: Media[] }

/**
 * POST /api/annotation-images（本文は生の PNG。サイズの上限なし）。
 * 書き込みを合成済みの画像を先にここへ送り、返った ID を `CreateAnnotationRequest.renderedImageId` に渡す。
 * 送られなかった画像は 1 時間でサーバが捨てる
 */
export type UploadAnnotationImageResponse = { imageId: string }

/** POST /api/annotations */
export interface CreateAnnotationRequest {
  mediaId: string
  frameMs?: number
  /** `POST /api/annotation-images` が返した、書き込み合成済み PNG の ID */
  renderedImageId: string
  strokes: Stroke[]
  comment: string
}
export type CreateAnnotationResponse = {
  annotation: Annotation
  /** 実行中のセッションが無く、差し戻しのために新しく起動したセッションの ID。UI が「再起動した」と案内するための省略可能な情報 */
  startedSessionId?: string
}

/** 送った差し戻しの 1 件。renderedPath はサーバの絶対パスなので含めない。文章だけの差し戻しには mediaId が無い */
export type TaskAnnotation = Pick<Annotation, 'id' | 'frameMs' | 'comment'> & { mediaId?: string; sentAt: string }

/** POST /api/tasks/:id/feedback（画像なしの文章だけの差し戻し） */
export interface CreateTaskFeedbackRequest {
  comment: string
}
export interface CreateTaskFeedbackResponse {
  instruction: TaskAnnotation
  /** CreateAnnotationResponse と同じ意味 */
  startedSessionId?: string
}

/** GET /api/tasks/:id/annotations（送信が古い順） */
export type ListTaskAnnotationsResponse = { annotations: TaskAnnotation[] }

// ---- AI（タスク作成チャット） ----

/** POST /api/projects/:id/task-chat */
export interface TaskChatRequest {
  presetId: string
  messages: TaskChatMessage[]
}
export interface TaskChatResponse {
  reply: string
  drafts: TaskDraft[]
}

// ---- AI（相談の履歴。サーバがプロジェクトごとに持つ） ----

/** GET /api/projects/:id/chat */
export interface GetProjectChatResponse {
  entries: ProjectChatEntry[]
  /** 履歴全体の入力・出力・キャッシュ読み書きの合計。usage が無い発言は数えない */
  totalTokens: number
}
/** POST /api/projects/:id/chat（画面は新しい発言だけを送る） */
export interface PostProjectChatRequest {
  presetId: string
  content: string
}
export interface PostProjectChatResponse {
  /** この送信で追加された 2 件 */
  entries: [user: ProjectChatEntry, assistant: ProjectChatEntry]
  totalTokens: number
}
/** DELETE /api/projects/:id/chat → 204 No Content（履歴のリセット。作ったタスクは消さない） */

/** GET /api/projects/:id/ai-context */
export type GetAiContextResponse = AiProjectContext
/** PUT /api/projects/:id/ai-context（手編集。保存すると edited: true になる） */
export interface UpdateAiContextRequest {
  overview: string
}
export type UpdateAiContextResponse = AiProjectContext
/** POST /api/projects/:id/ai-context/refresh（再生成。生成は非同期で、status: 'generating' を返す） */
export type RefreshAiContextResponse = AiProjectContext

/** GET /api/ai/roles */
export type ListAiRolesResponse = { roles: AiRole[] }
/** PUT /api/ai/roles（全件置き換え） */
export interface UpdateAiRolesRequest {
  roles: AiRole[]
}
export type UpdateAiRolesResponse = { roles: AiRole[] }

// ---- hooks ----

export const HOOK_EVENTS = ['stop', 'notification'] as const
export type HookEvent = (typeof HOOK_EVENTS)[number]
export interface HookRequest {
  sessionId: string
}

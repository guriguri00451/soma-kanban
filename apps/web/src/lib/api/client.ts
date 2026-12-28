import {
  API_ERROR_CODES,
  API_PATHS,
  type AgentPreset,
  type AiProjectContext,
  type AiRole,
  type AuthExchangeRequest,
  type AuthExchangeResponse,
  type CleanupWorktreesRequest,
  type CleanupWorktreesResponse,
  type WsTicketResponse,
  type Annotation,
  type ApiErrorCode,
  type CreateAnnotationRequest,
  type CreateAnnotationResponse,
  type CreatePresetRequest,
  type CreatePresetResponse,
  type CreateProjectRequest,
  type CreateProjectResponse,
  type CreateScanRootRequest,
  type CreateScanRootResponse,
  type CreateTaskFeedbackRequest,
  type CreateTaskFeedbackResponse,
  type CreateTaskRequest,
  type CreateTaskResponse,
  type FinishPreview,
  type FinishRequest,
  type FinishResponse,
  type GetAiContextResponse,
  type GetOrchestrationSettingsResponse,
  type GetGithubSettingsResponse,
  type GetPlayConfigResponse,
  type ProjectGithubSettings,
  type RetryTaskGithubResponse,
  type UpdateGithubSettingsResponse,
  type GetPlayOutputResponse,
  type GetPlayStateResponse,
  type GetProjectChatResponse,
  type PostProjectChatRequest,
  type PostProjectChatResponse,
  type GetSessionLogsResponse,
  type ListAiRolesResponse,
  type ListChildTasksResponse,
  type EditAttachmentResponse,
  type ListAttachmentsResponse,
  type ListMediaResponse,
  type ListPresetsResponse,
  type ListProjectsResponse,
  type ListScanRootsResponse,
  type ListSessionsResponse,
  type ListTasksResponse,
  type Media,
  type MoveTaskRequest,
  type MoveTaskResponse,
  type PlayConfig,
  type PlayState,
  type Project,
  type RescanResponse,
  type ScanRoot,
  type Session,
  type SessionLog,
  type RefreshAiContextResponse,
  type StartPlayResponse,
  type StartSessionRequest,
  type StartSessionResponse,
  type StopPlayResponse,
  type StopSessionResponse,
  type Task,
  type TaskAttachment,
  type TaskChatRequest,
  type TaskChatResponse,
  type OrchestrationSettings,
  type UpdateAiContextRequest,
  type UpdateAiContextResponse,
  type UpdateAiRolesRequest,
  type UpdateAiRolesResponse,
  type UpdatePlayConfigRequest,
  type UpdateProjectRequest,
  type UpdateProjectResponse,
  type UpdateOrchestrationSettingsResponse,
  type UpdatePlayConfigResponse,
  type UpdatePresetRequest,
  type UpdatePresetResponse,
  type UpdateTaskRequest,
  type UpdateTaskResponse,
  type UploadAnnotationImageResponse,
  type UploadAttachmentResponse,
} from '@soma-kanban/shared'

export class ApiError extends Error {
  readonly code: ApiErrorCode
  readonly status: number

  constructor(code: ApiErrorCode, status: number, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

export interface ApiClient {
  listProjects(): Promise<Project[]>
  createProject(request: CreateProjectRequest): Promise<Project>
  updateProject(projectId: string, request: UpdateProjectRequest): Promise<Project>
  rescanProjects(): Promise<Project[]>
  listScanRoots(): Promise<ScanRoot[]>
  createScanRoot(request: CreateScanRootRequest): Promise<ScanRoot>
  deleteScanRoot(rootId: string): Promise<void>

  listTasks(query?: { projectId?: string }): Promise<Task[]>
  createTask(request: CreateTaskRequest): Promise<Task>
  updateTask(taskId: string, request: UpdateTaskRequest): Promise<Task>
  moveTask(taskId: string, request: MoveTaskRequest): Promise<Task>
  deleteTask(taskId: string): Promise<void>
  getFinishPreview(taskId: string): Promise<FinishPreview>
  /** HEAD が expectedHead と違うと 409（message は FINISH_HEAD_MISMATCH_MESSAGE）。完了済み・実行中の 409 も固定文言で返る */
  finishTask(taskId: string, request: FinishRequest): Promise<FinishResponse>
  cleanupWorktrees(request: CleanupWorktreesRequest): Promise<CleanupWorktreesResponse>
  listChildTasks(parentId: string): Promise<ListChildTasksResponse>
  getOrchestrationSettings(): Promise<OrchestrationSettings>
  updateOrchestrationSettings(request: OrchestrationSettings): Promise<OrchestrationSettings>

  listSessions(query?: { taskId?: string }): Promise<Session[]>
  startSession(request: StartSessionRequest): Promise<Session>
  stopSession(sessionId: string): Promise<Session>
  getSessionLogs(sessionId: string, query?: { afterSeq?: number }): Promise<SessionLog[]>

  listPresets(): Promise<AgentPreset[]>
  createPreset(request: CreatePresetRequest): Promise<AgentPreset>
  updatePreset(presetId: string, request: UpdatePresetRequest): Promise<AgentPreset>
  deletePreset(presetId: string): Promise<void>

  startPlay(taskId: string): Promise<PlayState>
  stopPlay(taskId: string): Promise<PlayState>
  getPlayState(taskId: string): Promise<PlayState>
  getPlayOutput(taskId: string): Promise<string>
  getPlayConfig(projectId: string): Promise<PlayConfig>
  updatePlayConfig(projectId: string, request: UpdatePlayConfigRequest): Promise<PlayConfig>
  getGithubSettings(projectId: string): Promise<ProjectGithubSettings>
  updateGithubSettings(projectId: string, settings: ProjectGithubSettings): Promise<ProjectGithubSettings>
  retryTaskGithub(taskId: string): Promise<Task>

  listMedia(taskId: string): Promise<Media[]>
  /** 書き込み合成済みの PNG を生の本文で先に送り、差し戻しに渡す ID を受け取る（サイズの上限なし） */
  uploadAnnotationImage(png: Blob): Promise<string>
  createAnnotation(request: CreateAnnotationRequest): Promise<Annotation>
  /** 画像なしの文章だけの差し戻し */
  createTaskFeedback(taskId: string, request: CreateTaskFeedbackRequest): Promise<CreateTaskFeedbackResponse>

  listAttachments(taskId: string): Promise<TaskAttachment[]>
  /** 生の本文で送る（multipart ではない）。fileName は表示用 */
  uploadAttachment(taskId: string, file: Blob, fileName: string): Promise<TaskAttachment>
  deleteAttachment(taskId: string, attachmentId: string): Promise<void>
  /** 赤ペン後の画像で置き換える（添付は増えない） */
  replaceAttachmentImage(taskId: string, attachmentId: string, image: Blob): Promise<TaskAttachment>
  /** 置き換えた画像を消して元画像に戻す */
  revertAttachmentImage(taskId: string, attachmentId: string): Promise<TaskAttachment>

  taskChat(projectId: string, request: TaskChatRequest): Promise<TaskChatResponse>
  getProjectChat(projectId: string): Promise<GetProjectChatResponse>
  /** 同じプロジェクトで返事待ちがあると 409、件数の上限は 400 */
  postProjectChat(projectId: string, request: PostProjectChatRequest): Promise<PostProjectChatResponse>
  resetProjectChat(projectId: string): Promise<void>
  getAiContext(projectId: string): Promise<AiProjectContext>
  updateAiContext(projectId: string, request: UpdateAiContextRequest): Promise<AiProjectContext>
  refreshAiContext(projectId: string): Promise<AiProjectContext>
  listAiRoles(): Promise<AiRole[]>
  updateAiRoles(request: UpdateAiRolesRequest): Promise<AiRole[]>

  /** 起動コードをセッショントークンに交換する。認証不要で、401 でも onUnauthorized は呼ばない */
  exchangeCode(code: string): Promise<string>
  /** WS 接続用の 1 回限りのチケットを発行する */
  issueWsTicket(): Promise<string>
  /** Bearer 付きで GET して Blob を返す。`<img>` / `<video>` は Bearer を付けられないため、メディアはこれ経由で表示する */
  getBlob(path: string): Promise<Blob>
}

export interface ApiClientOptions {
  fetch?: typeof fetch
  getToken?: () => string | undefined
  /** 401 を受けたときに、そのリクエストで送ったトークンを渡して呼ぶ（exchange 自体の 401 を除く） */
  onUnauthorized?: (rejectedToken: string | undefined) => void
}

type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'

const isApiErrorCode = (value: unknown): value is ApiErrorCode =>
  typeof value === 'string' && (API_ERROR_CODES as readonly string[]).includes(value)

// API_PATHS は ID をエンコードしないので、"/" 等を含む ID が別パスにならないようここで包む
const encodeId = encodeURIComponent

function withQuery(path: string, params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value))
  }
  const queryString = search.toString()
  return queryString ? `${path}?${queryString}` : path
}

/** 失敗レスポンスから ApiError を作る。サーバ以外（プロキシ等）が返した本文でも原因を残す */
async function toApiError(
  response: Response,
  method: HttpMethod,
  path: string,
  // exchange は成功本文にトークンを含むので、想定外の応答でも本文をメッセージに写さない
  shouldIncludeBody = true,
): Promise<ApiError> {
  const where = `${method} ${path}`
  let text = ''
  try {
    text = await response.text()
  } catch (cause) {
    return new ApiError('internal_error', response.status, `${where}: HTTP ${response.status}（本文を読めませんでした）`, { cause })
  }
  try {
    const body: unknown = JSON.parse(text)
    const error = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error
    if (error && isApiErrorCode(error.code) && typeof error.message === 'string') {
      return new ApiError(error.code, response.status, error.message)
    }
  } catch {
    // JSON でない本文は下で扱う
  }
  const snippet = shouldIncludeBody ? text.slice(0, 200) : ''
  return new ApiError(
    'internal_error',
    response.status,
    `${where}: HTTP ${response.status}（想定外の応答形式）${snippet ? `: ${snippet}` : ''}`,
  )
}

export function createApiClient(options: ApiClientOptions = {}): ApiClient {
  // 呼び出し時に globalThis.fetch を引く（import 時に束縛するとテストの差し替えが効かない）
  const fetchImpl: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init))

  /** `isPublic` は認証不要の呼び出し（exchange）。Bearer を付けず、401 でも onUnauthorized を呼ばない */
  async function send(method: HttpMethod, path: string, body?: unknown, isPublic = false): Promise<Response> {
    const headers: Record<string, string> = {}
    const isRawBody = body instanceof Blob
    if (isRawBody) headers['content-type'] = body.type || 'application/octet-stream'
    else if (body !== undefined) headers['content-type'] = 'application/json'
    const token = isPublic ? undefined : options.getToken?.()
    if (token) headers.authorization = `Bearer ${token}`
    let response: Response
    try {
      response = await fetchImpl(path, {
        method,
        headers: Object.keys(headers).length > 0 ? headers : undefined,
        body: body === undefined ? undefined : isRawBody ? body : JSON.stringify(body),
      })
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause)
      throw new ApiError('internal_error', 0, `${method} ${path}: サーバに接続できませんでした（${reason}）`, { cause })
    }
    if (!response.ok) {
      if (response.status === 401 && !isPublic) options.onUnauthorized?.(token)
      throw await toApiError(response, method, path, !isPublic)
    }
    return response
  }

  async function request<T>(method: HttpMethod, path: string, body?: unknown, isPublic = false): Promise<T> {
    const response = await send(method, path, body, isPublic)
    if (response.status === 204) return undefined as T
    try {
      return (await response.json()) as T
    } catch (cause) {
      throw new ApiError('internal_error', response.status, `${method} ${path}: 成功応答の JSON を解釈できませんでした`, { cause })
    }
  }

  return {
    listProjects: async () => (await request<ListProjectsResponse>('GET', API_PATHS.projects)).projects,
    createProject: async (req) => (await request<CreateProjectResponse>('POST', API_PATHS.projects, req)).project,
    updateProject: async (projectId, req) =>
      (await request<UpdateProjectResponse>('PATCH', API_PATHS.project(encodeId(projectId)), req)).project,
    rescanProjects: async () => (await request<RescanResponse>('POST', API_PATHS.projectsRescan)).projects,
    listScanRoots: async () => (await request<ListScanRootsResponse>('GET', API_PATHS.scanRoots)).scanRoots,
    createScanRoot: async (req) => (await request<CreateScanRootResponse>('POST', API_PATHS.scanRoots, req)).scanRoot,
    deleteScanRoot: (rootId) => request<void>('DELETE', API_PATHS.scanRoot(encodeId(rootId))),

    listTasks: async (query = {}) =>
      (await request<ListTasksResponse>('GET', withQuery(API_PATHS.tasks, { projectId: query.projectId }))).tasks,
    createTask: async (req) => (await request<CreateTaskResponse>('POST', API_PATHS.tasks, req)).task,
    updateTask: async (taskId, req) => (await request<UpdateTaskResponse>('PATCH', API_PATHS.task(encodeId(taskId)), req)).task,
    moveTask: async (taskId, req) => (await request<MoveTaskResponse>('POST', API_PATHS.taskMove(encodeId(taskId)), req)).task,
    deleteTask: (taskId) => request<void>('DELETE', API_PATHS.task(encodeId(taskId))),
    getFinishPreview: (taskId) => request<FinishPreview>('GET', API_PATHS.taskFinishPreview(encodeId(taskId))),
    finishTask: (taskId, req) => request<FinishResponse>('POST', API_PATHS.taskFinish(encodeId(taskId)), req),
    cleanupWorktrees: (req) => request<CleanupWorktreesResponse>('POST', API_PATHS.worktreesCleanup, req),

    listSessions: async (query = {}) =>
      (await request<ListSessionsResponse>('GET', withQuery(API_PATHS.sessions, { taskId: query.taskId }))).sessions,
    startSession: async (req) => (await request<StartSessionResponse>('POST', API_PATHS.sessions, req)).session,
    stopSession: async (sessionId) =>
      (await request<StopSessionResponse>('POST', API_PATHS.sessionStop(encodeId(sessionId)))).session,
    getSessionLogs: async (sessionId, query = {}) =>
      (await request<GetSessionLogsResponse>('GET', withQuery(API_PATHS.sessionLogs(encodeId(sessionId)), { afterSeq: query.afterSeq }))).logs,

    listChildTasks: (parentId) => request<ListChildTasksResponse>('GET', API_PATHS.taskChildren(encodeId(parentId))),
    getOrchestrationSettings: () => request<GetOrchestrationSettingsResponse>('GET', API_PATHS.orchestrationSettings),
    updateOrchestrationSettings: (req) =>
      request<UpdateOrchestrationSettingsResponse>('PUT', API_PATHS.orchestrationSettings, req),

    listPresets: async () => (await request<ListPresetsResponse>('GET', API_PATHS.presets)).presets,
    createPreset: async (req) => (await request<CreatePresetResponse>('POST', API_PATHS.presets, req)).preset,
    updatePreset: async (presetId, req) =>
      (await request<UpdatePresetResponse>('PATCH', API_PATHS.preset(encodeId(presetId)), req)).preset,
    deletePreset: (presetId) => request<void>('DELETE', API_PATHS.preset(encodeId(presetId))),

    startPlay: async (taskId) => (await request<StartPlayResponse>('POST', API_PATHS.taskPlay(encodeId(taskId)))).play,
    stopPlay: async (taskId) => (await request<StopPlayResponse>('POST', API_PATHS.taskPlayStop(encodeId(taskId)))).play,
    getPlayState: async (taskId) => (await request<GetPlayStateResponse>('GET', API_PATHS.taskPlay(encodeId(taskId)))).play,
    getPlayOutput: async (taskId) => (await request<GetPlayOutputResponse>('GET', API_PATHS.taskPlayOutput(encodeId(taskId)))).output,
    getPlayConfig: async (projectId) =>
      (await request<GetPlayConfigResponse>('GET', API_PATHS.projectPlayConfig(encodeId(projectId)))).config,
    getGithubSettings: async (projectId) =>
      (await request<GetGithubSettingsResponse>('GET', API_PATHS.projectGithubSettings(encodeId(projectId)))).settings,
    updateGithubSettings: async (projectId, settings) =>
      (await request<UpdateGithubSettingsResponse>('PUT', API_PATHS.projectGithubSettings(encodeId(projectId)), settings)).settings,
    retryTaskGithub: async (taskId) =>
      (await request<RetryTaskGithubResponse>('POST', API_PATHS.taskGithubRetry(encodeId(taskId)))).task,
    updatePlayConfig: async (projectId, req) =>
      (await request<UpdatePlayConfigResponse>('PUT', API_PATHS.projectPlayConfig(encodeId(projectId)), req)).config,

    listMedia: async (taskId) => (await request<ListMediaResponse>('GET', API_PATHS.taskMedia(encodeId(taskId)))).media,
    uploadAnnotationImage: async (png) =>
      (await request<UploadAnnotationImageResponse>('POST', API_PATHS.annotationImages, png)).imageId,
    createAnnotation: async (req) =>
      (await request<CreateAnnotationResponse>('POST', API_PATHS.annotations, req)).annotation,
    createTaskFeedback: (taskId, req) =>
      request<CreateTaskFeedbackResponse>('POST', API_PATHS.taskFeedback(encodeId(taskId)), req),

    listAttachments: async (taskId) =>
      (await request<ListAttachmentsResponse>('GET', API_PATHS.taskAttachments(encodeId(taskId)))).attachments,
    uploadAttachment: async (taskId, file, fileName) =>
      (await request<UploadAttachmentResponse>('POST', withQuery(API_PATHS.taskAttachments(encodeId(taskId)), { fileName }), file)).attachment,
    deleteAttachment: (taskId, attachmentId) =>
      request<void>('DELETE', API_PATHS.taskAttachment(encodeId(taskId), encodeId(attachmentId))),
    replaceAttachmentImage: async (taskId, attachmentId, image) =>
      (await request<EditAttachmentResponse>('PUT', API_PATHS.taskAttachmentEdited(encodeId(taskId), encodeId(attachmentId)), image)).attachment,
    revertAttachmentImage: async (taskId, attachmentId) =>
      (await request<EditAttachmentResponse>('DELETE', API_PATHS.taskAttachmentEdited(encodeId(taskId), encodeId(attachmentId)))).attachment,

    taskChat: (projectId, req) => request<TaskChatResponse>('POST', API_PATHS.projectTaskChat(encodeId(projectId)), req),
    getProjectChat: (projectId) => request<GetProjectChatResponse>('GET', API_PATHS.projectChat(encodeId(projectId))),
    postProjectChat: (projectId, req) => request<PostProjectChatResponse>('POST', API_PATHS.projectChat(encodeId(projectId)), req),
    resetProjectChat: (projectId) => request<void>('DELETE', API_PATHS.projectChat(encodeId(projectId))),
    getAiContext: (projectId) => request<GetAiContextResponse>('GET', API_PATHS.projectAiContext(encodeId(projectId))),
    updateAiContext: (projectId, req) =>
      request<UpdateAiContextResponse>('PUT', API_PATHS.projectAiContext(encodeId(projectId)), req),
    refreshAiContext: (projectId) =>
      request<RefreshAiContextResponse>('POST', API_PATHS.projectAiContextRefresh(encodeId(projectId))),
    listAiRoles: async () => (await request<ListAiRolesResponse>('GET', API_PATHS.aiRoles)).roles,
    updateAiRoles: async (req) => (await request<UpdateAiRolesResponse>('PUT', API_PATHS.aiRoles, req)).roles,

    exchangeCode: async (code) =>
      (await request<AuthExchangeResponse>('POST', API_PATHS.authExchange, { code } satisfies AuthExchangeRequest, true)).token,
    issueWsTicket: async () => (await request<WsTicketResponse>('POST', API_PATHS.authWsTicket)).ticket,
    getBlob: async (path) => {
      const response = await send('GET', path)
      try {
        return await response.blob()
      } catch (cause) {
        throw new ApiError('internal_error', response.status, `GET ${path}: 本文を読めませんでした`, { cause })
      }
    },
  }
}

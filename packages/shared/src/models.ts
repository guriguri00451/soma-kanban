// ID はすべて string、日時は ISO 8601 の string（JSON でそのまま往復させるため Brand 型・Date は使わない）

export type TaskColumn = 'todo' | 'in_progress' | 'review' | 'done'
export type SessionStatus = 'starting' | 'running' | 'waiting' | 'exited' | 'orphaned'
export type MediaKind = 'image' | 'video'
export type MediaSource = 'capture' | 'agent'
export type ProjectSource = 'scan' | 'manual'

export const TASK_ROLES = ['coordinator', 'worker', 'investigator'] as const
/** 親子タスクでの役割。role が無いタスクは通常のタスク */
export type TaskRole = (typeof TASK_ROLES)[number]

/** 子に割り当てられる役割（coordinator は親だけが持つ） */
export const CHILD_TASK_ROLES = ['worker', 'investigator'] as const
export type ChildTaskRole = (typeof CHILD_TASK_ROLES)[number]

/**
 * オーケストレーション上の進行状態。ボードの列（TaskColumn）とは独立に持つ。
 * blocked: 子が判断待ち・外部要因で止まっていて、親の対応が要る
 * rework: 差し戻しを受けて作業をやり直している
 */
export const ORCHESTRATION_STATES = ['pending', 'running', 'blocked', 'rework', 'merged', 'failed'] as const
export type OrchestrationState = (typeof ORCHESTRATION_STATES)[number]

export const FINISH_MODES = ['pr', 'merge'] as const
/** 完了処理のやり方。pr: PR を作る / merge: base ブランチへマージして push する */
export type FinishMode = (typeof FINISH_MODES)[number]

export function isFinishMode(value: unknown): value is FinishMode {
  return (FINISH_MODES as readonly unknown[]).includes(value)
}

export function isTaskRole(value: unknown): value is TaskRole {
  return (TASK_ROLES as readonly unknown[]).includes(value)
}
export function isChildTaskRole(value: unknown): value is ChildTaskRole {
  return (CHILD_TASK_ROLES as readonly unknown[]).includes(value)
}
export function isOrchestrationState(value: unknown): value is OrchestrationState {
  return (ORCHESTRATION_STATES as readonly unknown[]).includes(value)
}

export interface Project {
  id: string
  name: string
  path: string
  source: ProjectSource
  rootId?: string
  /** false は一覧・ボードの「すべて」・新規タスクの候補から隠す（データは残す） */
  isActive: boolean
  /** 未設定は `pr` として扱う */
  finishMode?: FinishMode
  /**
   * 新しく作るタスクの worktree に、メインのチェックアウトから symlink で用意するファイル（ルートからの相対パス）。
   * サーバは常に返す。省略可能なのは、この項目より前に作ったモック・テストのデータをそのまま使えるようにするため
   */
  sharedFiles?: string[]
}

export interface ScanRoot {
  id: string
  path: string
}

export interface AgentPreset {
  id: string
  name: string
  command: string
  args: string[]
  env: Record<string, string>
}

export interface Task {
  id: string
  projectId: string
  title: string
  description: string
  column: TaskColumn
  /** 列内の並び順（0 始まり、昇順） */
  order: number
  /** 手動で動かした後、次に状態が変わるまで自動移動しない印 */
  manualOverride: boolean
  branch?: string
  worktreePath?: string
  /** 親（coordinator）のタスク ID。親が削除されると外れる（子の作業成果は残すため） */
  parentId?: string
  role?: TaskRole
  orchestrationState?: OrchestrationState
  /** 連携先 GitHub の Issue / PR。連携が OFF のプロジェクトでは付かない */
  issueNumber?: number
  issueUrl?: string
  prUrl?: string
  /** 直近の GitHub 操作の失敗。成功すると消える。Done への遷移や作成そのものは止めない */
  githubError?: TaskGithubError
  createdAt: string
  updatedAt: string
}

export const GITHUB_OPERATIONS = ['issue', 'pr'] as const
export type GithubOperation = (typeof GITHUB_OPERATIONS)[number]

export interface TaskGithubError {
  operation: GithubOperation
  /** 画面にそのまま出せる文言（パスは伏せ済み） */
  message: string
}

/** プロジェクト単位の GitHub 連携設定。既定は全項目 OFF（外部通信しない） */
export interface ProjectGithubSettings {
  isIssueEnabled: boolean
  isPrEnabled: boolean
  /** 未指定なら PR 作成時にリポジトリの既定ブランチを使う */
  baseBranch?: string
  /** Issue / PR に付けるラベル。存在しなければ作る */
  labels: string[]
}

export const DEFAULT_GITHUB_SETTINGS: Readonly<ProjectGithubSettings> = Object.freeze({
  isIssueEnabled: false,
  isPrEnabled: false,
  labels: [],
})

interface SessionBase {
  id: string
  taskId: string
  presetId: string
  pid?: number
  startedAt: string
  endedAt?: string
}

/** `exited` のときだけ exitCode が入る */
export type Session =
  | (SessionBase & { status: 'exited'; exitCode: number })
  | (SessionBase & { status: Exclude<SessionStatus, 'exited'>; exitCode?: undefined })

export interface SessionLog {
  sessionId: string
  seq: number
  chunk: string
}

export interface PlayConfig {
  projectId: string
  command?: string
  readyPattern?: string
}

export interface Media {
  id: string
  taskId: string
  sessionId?: string
  kind: MediaKind
  source: MediaSource
  path: string
  createdAt: string
}

export type AttachmentMime = 'image/png' | 'image/jpeg'

/** ユーザーがタスクに添えた参考画像。`media`（エージェント成果物）とは別物 */
export interface TaskAttachment {
  id: string
  taskId: string
  /** 表示用の元ファイル名。保存先のパスには使わない */
  fileName: string
  mime: AttachmentMime
  sizeBytes: number
  createdAt: string
  /** 赤ペンで置き換えた画像。あれば表示・エージェントへの受け渡しはこちら。元画像は消さずに残し、「元に戻す」でこれを消す */
  edited?: AttachmentEdit
}

export interface AttachmentEdit {
  mime: AttachmentMime
  sizeBytes: number
  /** 置き換えのたびに増える（元に戻しても戻らない）。作業ディレクトリへのコピー名と画面の再取得の目印に使う */
  revision: number
  editedAt: string
}

/** 赤ペンの 1 本の線・図形。座標は元画像のピクセル基準 */
export interface Stroke {
  tool: 'pen' | 'arrow' | 'rect' | 'text'
  color: string
  width: number
  points: Array<{ x: number; y: number }>
  text?: string
}

export interface Annotation {
  id: string
  mediaId: string
  frameMs?: number
  strokes: Stroke[]
  comment: string
  renderedPath: string
  sentAt?: string
}

// ID はすべて string、日時は ISO 8601 の string（JSON でそのまま往復させるため Brand 型・Date は使わない）

export type TaskColumn = 'todo' | 'in_progress' | 'review' | 'done'
export type SessionStatus = 'starting' | 'running' | 'waiting' | 'exited' | 'orphaned'
export type MediaKind = 'image' | 'video'
export type MediaSource = 'capture' | 'agent'
export type ProjectSource = 'scan' | 'manual'

export interface Project {
  id: string
  name: string
  path: string
  source: ProjectSource
  rootId?: string
  /** false は一覧・ボードの「すべて」・新規タスクの候補から隠す（データは残す） */
  isActive: boolean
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
  createdAt: string
  updatedAt: string
}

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

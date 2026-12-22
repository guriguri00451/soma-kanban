import type { ChildTaskRole, Session, Task } from './models.js'

/** プリセットを割り当てる枠。final_review は役割ではなく、統合後の最終レビュー用の枠 */
export const ORCHESTRATION_PRESET_SLOTS = ['coordinator', 'worker', 'investigator', 'final_review'] as const
export type OrchestrationPresetSlot = (typeof ORCHESTRATION_PRESET_SLOTS)[number]

/** 枠ごとに使う AgentPreset の ID。未指定の枠は UI で選ぶまで起動しない */
export type OrchestrationPresetSettings = Partial<Record<OrchestrationPresetSlot, string>>

/** 枠ごとのモデル指定。起動時に claude プリセットの args へ `--model <値>` として足す。未指定はプリセットのまま */
export type OrchestrationModelSettings = Partial<Record<OrchestrationPresetSlot, string>>

/** コマンドライン引数に入るので、英数と `._:-` だけに絞る。先頭の `-` は別のフラグとして読まれうるので許さない */
const MODEL_NAME_PATTERN = /^[A-Za-z0-9._:][A-Za-z0-9._:-]{0,63}$/

export function isValidModelName(value: unknown): value is string {
  return typeof value === 'string' && MODEL_NAME_PATTERN.test(value)
}

/** `--model` の書式を確認できているのは claude だけ。codex / gemini 等には足さない */
export function supportsModelOverride(command: string): boolean {
  return (command.split(/[\\/]/).pop() ?? '') === 'claude'
}

/**
 * args の `--model X` / `--model=X` を取り除いて `--model <model>` を足す（配列のまま。シェルは通さない）。
 * `--` があるとそれ以降は位置引数になるので、その手前に入れる
 */
export function applyModelToArgs(args: readonly string[], model: string): string[] {
  const kept: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string
    if (arg === '--model') {
      index += 1
      continue
    }
    if (arg.startsWith('--model=')) continue
    kept.push(arg)
  }
  const separatorIndex = kept.indexOf('--')
  if (separatorIndex === -1) return [...kept, '--model', model]
  return [...kept.slice(0, separatorIndex), '--model', model, ...kept.slice(separatorIndex)]
}

export const ORCHESTRATION_MODEL_FAMILIES = ['sonnet', 'opus'] as const
export type OrchestrationModelFamily = (typeof ORCHESTRATION_MODEL_FAMILIES)[number]

/** 推奨のモデル系統。coordinator と実装は Sonnet、調査と最終レビューは Opus */
export const RECOMMENDED_MODEL_FAMILIES: Readonly<Record<OrchestrationPresetSlot, OrchestrationModelFamily>> = {
  coordinator: 'sonnet',
  worker: 'sonnet',
  investigator: 'opus',
  final_review: 'opus',
}

export function isOrchestrationPresetSlot(value: unknown): value is OrchestrationPresetSlot {
  return (ORCHESTRATION_PRESET_SLOTS as readonly unknown[]).includes(value)
}

/** 統合用ブランチの接頭辞。ブランチ名は `orch/<作業名>` */
export const INTEGRATION_BRANCH_PREFIX = 'orch/'
export const MAX_WORK_NAME_LENGTH = 64
const WORK_NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/

/** git の ref として安全な作業名か（小文字英数とハイフン。`/` や `..` を含めない） */
export function isValidWorkName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_WORK_NAME_LENGTH && WORK_NAME_PATTERN.test(value)
}

export function integrationBranchName(workName: string): string {
  if (!isValidWorkName(workName)) throw new Error(`Invalid work name: ${JSON.stringify(workName)}`)
  return `${INTEGRATION_BRANCH_PREFIX}${workName}`
}

// ---- API 型（パスは api.ts の API_PATHS） ----

/** POST /api/tasks/:parentId/children */
export interface CreateChildTaskRequest {
  title: string
  description?: string
  role: ChildTaskRole
  /** 省略時は true（子は親と別の worktree で作業させる） */
  createWorktree?: boolean
}
export type CreateChildTaskResponse = { task: Task }

/** 子 1 件の現在の状態。親が進捗を読むための要約 */
export interface ChildTaskStatus {
  task: Task
  /** 最新のセッション。まだ起動していなければ無い */
  latestSession?: Session
  /** 最新セッションの出力の末尾（判断材料用。長さはサーバが丸める） */
  outputTail?: string
}

/** GET /api/tasks/:parentId/children */
export type ListChildTasksResponse = { parent: Task; children: ChildTaskStatus[] }

/** POST /api/tasks/:parentId/children/:childId/feedback（子への差し戻し） */
export interface SendChildFeedbackRequest {
  message: string
}
export interface SendChildFeedbackResponse {
  task: Task
  /** 実行中のセッションが無く、差し戻しのために新しく起動したセッションの ID */
  startedSessionId?: string
}

/** POST /api/tasks/:parentId/orchestration/merge（子のブランチを `orch/<workName>` へマージ） */
export interface MergeChildrenRequest {
  workName: string
  /** 省略時は、マージ可能な（merged / failed でない）子すべて */
  childIds?: string[]
}
export interface MergeChildOutcome {
  childId: string
  result: 'merged' | 'conflict' | 'skipped'
  /** conflict / skipped の理由 */
  reason?: string
}
export interface MergeChildrenResponse {
  /** 統合先ブランチ（`orch/<workName>`） */
  branch: string
  outcomes: MergeChildOutcome[]
}

/** GET /api/tasks/:id/plan（親の計画欄。人が編集した内容もここから読む） */
export interface GetTaskPlanResponse {
  /** 計画欄が無ければ null */
  plan: string | null
}
/** PUT /api/tasks/:id/plan（概要の計画欄だけを差し替える。依頼文は変えない） */
export interface UpdateTaskPlanRequest {
  plan: string
}
export type UpdateTaskPlanResponse = { task: Task; plan: string }

/** GET・PUT /api/orchestration/settings */
export interface OrchestrationSettings {
  presets: OrchestrationPresetSettings
  /** 無くてもよい（古い設定ファイル・クライアントとの後方互換） */
  models?: OrchestrationModelSettings
}
export type GetOrchestrationSettingsResponse = OrchestrationSettings
export type UpdateOrchestrationSettingsRequest = OrchestrationSettings
export type UpdateOrchestrationSettingsResponse = OrchestrationSettings

import {
  ORCHESTRATION_PRESET_SLOTS, supportsModelOverride,
  type OrchestrationModelSettings, type OrchestrationSettings, type ServerMessage, type Task,
} from '@soma-kanban/shared'
import type { Store } from '../store/index.js'
import { buildCoordinatorPrompt } from './coordinator-prompt.js'
import { SessionLaunchError, startSessionAndWaitUntilReady, type LaunchTiming } from './launch.js'
import type { SessionManager } from './manager.js'
import type { AttachmentPromptBuilder } from '../attachments/delivery.js'
import { flattenForTerminal } from './terminal-text.js'

const MAX_PROMPT_CHARS = 4000
const LIVE_STATUSES = ['starting', 'running', 'waiting']

const FAILURE_MESSAGES: Record<SessionLaunchError['failure'], string> = {
  start_failed: 'エージェントを起動できませんでした',
  exited: '起動したエージェントがすぐに終了しました',
  timeout: 'エージェントの準備が時間内に整いませんでした',
}

type AutoRunSessions = Pick<SessionManager, 'write' | 'start' | 'stop' | 'subscribe'>

export interface AutoRunOptions {
  store: Store
  sessions: AutoRunSessions
  publish: (message: ServerMessage) => void
  /** 送信後に呼ぶ。WS の入力と同じく StatusEngine.noteUserInput を渡す */
  noteUserInput?: (sessionId: string) => void
  launchTiming?: LaunchTiming
  /** 親（role=coordinator）の起動プリセットと、子に使わせるプリセットの案内に使う。無ければ枠は未設定として扱う */
  orchestrationSettings?: { get(): Promise<OrchestrationSettings> }
  /** 渡すと、添付画像のパスを指示の後ろに足して 1 回の入力で送る（通常タスクのみ。coordinator には足さない） */
  attachmentPrompts?: Pick<AttachmentPromptBuilder, 'build'>
}

/**
 * タスクを In Progress に入れたとき、エージェントを起動して title + description を指示として送る。
 * 失敗してもカードは動かさない（人が置いた場所を尊重し、画面には通知で知らせる）
 */
export class TaskAutoRunner {
  /** 連続ドロップ・並行リクエストで同じタスクに 2 つ起動しないための排他 */
  private readonly running = new Set<string>()

  constructor(private readonly options: AutoRunOptions) {}

  /** 移動の前後の列を見て、In Progress への「入り直し」のときだけ起動する。列内の並べ替えでは動かさない */
  maybeStart(task: Task, previousColumn: Task['column']): Promise<void> {
    if (task.column !== 'in_progress' || previousColumn === 'in_progress') return Promise.resolve()
    return this.run(task.id)
  }

  private async run(taskId: string): Promise<void> {
    if (this.running.has(taskId)) return
    this.running.add(taskId)
    try {
      await this.start(taskId)
    } catch (error) {
      // 内部の例外文には絶対パスが入りうるので、利用者向けには固定文言だけ出す
      console.error('[auto-run] failed:', error instanceof Error ? error.name : 'unknown error')
      this.warn(taskId, 'エージェントの自動実行に失敗しました')
    } finally {
      this.running.delete(taskId)
    }
  }

  private async start(taskId: string): Promise<void> {
    const { store, sessions } = this.options
    const task = store.tasks.get(taskId)
    if (!task) return
    const history = store.sessions.list({ taskId })
    // 既に動いているエージェントがあれば、二重に起動して指示を重ねない
    if (history.some((session) => LIVE_STATUSES.includes(session.status))) return

    const isCoordinator = task.role === 'coordinator'
    const settings = isCoordinator ? await this.options.orchestrationSettings?.get() : undefined
    const presets = settings?.presets ?? {}
    const presetId = this.pickPresetId(isCoordinator ? presets.coordinator : undefined, history.at(-1)?.presetId)
    if (!presetId) {
      this.warn(taskId, 'エージェントのプリセットが無いため、自動実行できません')
      return
    }
    // 設定したプリセットを実際に使うときだけモデルを足す。履歴や先頭プリセットへのフォールバック時は指定を当てない
    const model = isCoordinator && presetId === presets.coordinator ? settings?.models?.coordinator : undefined
    let sessionId: string
    try {
      sessionId = (await startSessionAndWaitUntilReady(sessions, { taskId, presetId, ...(model && { model }) }, this.options.launchTiming)).id
    } catch (error) {
      this.warn(taskId, error instanceof SessionLaunchError ? FAILURE_MESSAGES[error.failure] : FAILURE_MESSAGES.start_failed)
      return
    }
    // coordinator には添付を足さない（ルール本文が長く、パスを足すと上限で削れうるため）
    const text = isCoordinator ? buildCoordinatorPrompt({ task, presets, models: this.modelsForPrompt(settings) }) : await this.buildTaskPrompt(task, presetId)
    // 末尾の \r はここで付ける 1 つだけ。本文は無害化済み・画像のパスは検査済みなので追加の Enter や制御入力を含められない。
    // 指示と画像を別々に送ると、2 回目が作業中の入力として積まれてしまうので 1 回にまとめる
    sessions.write(sessionId, `${text}\r`)
    this.options.noteUserInput?.(sessionId)
  }

  private async buildTaskPrompt(task: Task, presetId: string): Promise<string> {
    const imagePrompt = await this.buildImagePrompt(task.id, presetId)
    // 画像パスは途中で切れると読めなくなるので、削るのは指示の側。合計が上限に収まるようにする
    const instructionBudget = Math.max(MAX_PROMPT_CHARS - (imagePrompt === '' ? 0 : Array.from(imagePrompt).length + 1), 0)
    const instruction = flattenForTerminal(`${task.title} ${task.description}`, instructionBudget)
    return [instruction, imagePrompt].filter((part) => part !== '').join(' ')
  }

  /** 渡せない場合は指示だけで続行し、理由を通知する（画像が無い・対象外のときは通知しない） */
  private async buildImagePrompt(taskId: string, presetId: string): Promise<string> {
    if (!this.options.attachmentPrompts) return ''
    const result = await this.options.attachmentPrompts.build({ taskId, presetId })
    if (result.status === 'ready') return result.prompt
    if (result.reason === 'copy_failed' || result.reason === 'unsafe_path') this.warn(taskId, result.message)
    return ''
  }

  /** 設定済みの枠、無ければ直前のセッションのプリセット。どちらも消されていれば先頭のプリセット */
  /** プロンプトに載せるのは、起動時に実際に反映される分（claude プリセット）だけ */
  private modelsForPrompt(settings: OrchestrationSettings | undefined): OrchestrationModelSettings {
    const shown: OrchestrationModelSettings = {}
    for (const slot of ORCHESTRATION_PRESET_SLOTS) {
      const presetId = settings?.presets[slot]
      const model = settings?.models?.[slot]
      const preset = presetId === undefined ? undefined : this.options.store.presets.get(presetId)
      if (model !== undefined && preset !== undefined && supportsModelOverride(preset.command)) shown[slot] = model
    }
    return shown
  }

  private pickPresetId(configuredPresetId: string | undefined, previousPresetId: string | undefined): string | undefined {
    const { presets } = this.options.store
    if (configuredPresetId && presets.get(configuredPresetId)) return configuredPresetId
    if (previousPresetId && presets.get(previousPresetId)) return previousPresetId
    return presets.list()[0]?.id
  }

  private warn(taskId: string, body: string): void {
    this.options.publish({ type: 'notify', title: '自動実行できませんでした', body, level: 'warning', taskId })
  }
}

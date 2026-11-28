import type { AttachmentDelivery } from '@soma-kanban/shared'
import type { Store } from '../store/index.js'
import { buildAttachmentPrompt, supportsImagePathPrompt, UnsafeAttachmentPathError } from './prompt.js'
import type { AttachmentStorage } from './storage.js'
import { copyAttachmentsToWorkdir, WorkdirCopyError } from './workdir.js'

type Skipped = Extract<AttachmentDelivery, { status: 'skipped' }>

export type AttachmentPromptResult =
  | { status: 'ready'; prompt: string; count: number }
  | Skipped

// 理由の文言は画面にそのまま出る。絶対パスや内部のエラー文は入れない
const MESSAGES = {
  no_attachments: 'このタスクには添付画像がありません',
  unsupported_preset: 'このエージェントは画像パスの受け渡しに対応していないため、画像は渡していません',
  copy_failed: '添付画像を作業ディレクトリへコピーできなかったため、画像は渡していません',
  unsafe_path: '作業ディレクトリのパスに端末へ流せない文字が含まれるため、画像は渡していません',
} as const

const skipped = (reason: Skipped['reason']): Skipped => ({ status: 'skipped', reason, message: MESSAGES[reason] })

/**
 * タスクの添付画像を、エージェントへ送るプロンプトに変える。送信そのもの（PTY への write）は呼び出し側が行う。
 * 起動直後の自動実行ではタスクの指示と 1 回の入力にまとめたいので、準備と送信を分けている
 */
export class AttachmentPromptBuilder {
  constructor(private readonly store: Store, private readonly storage: AttachmentStorage) {}

  async build(input: { taskId: string; presetId: string }): Promise<AttachmentPromptResult> {
    const task = this.store.tasks.get(input.taskId)
    const preset = this.store.presets.get(input.presetId)
    const project = task && this.store.projects.get(task.projectId)
    if (!task || !preset || !project) return skipped('copy_failed')

    const attachments = this.store.attachments.list(task.id)
    if (attachments.length === 0) return skipped('no_attachments')
    if (!supportsImagePathPrompt(preset.command)) return skipped('unsupported_preset')

    try {
      const paths = await copyAttachmentsToWorkdir(task.worktreePath ?? project.path, attachments, (a) => this.storage.filePath({ ...a, taskId: task.id }))
      return { status: 'ready', prompt: buildAttachmentPrompt(paths), count: paths.length }
    } catch (error) {
      if (error instanceof UnsafeAttachmentPathError) return skipped('unsafe_path')
      if (error instanceof WorkdirCopyError) {
        console.warn('[attachments] copy to workdir failed:', error.message)
        return skipped('copy_failed')
      }
      throw error
    }
  }
}

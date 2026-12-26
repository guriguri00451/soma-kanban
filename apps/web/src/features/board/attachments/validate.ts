import { ATTACHMENT_MIME_TYPES, MAX_ATTACHMENTS_PER_TASK } from '@soma-kanban/shared'

export interface AttachmentCheck {
  accepted: File[]
  /** 弾いたファイルごとの理由。そのまま画面に出せる文面 */
  errors: string[]
}

/**
 * サーバと同じ上限を送信前に見る。サーバが最終判定だが、本文を送ってから
 * 弾かれるのは無駄なので、枚数・形式はここで先に落とす。サイズの上限は設けない。
 */
export function checkAttachmentFiles(files: readonly File[], currentCount: number): AttachmentCheck {
  const accepted: File[] = []
  const errors: string[] = []
  for (const file of files) {
    const name = `「${file.name}」`
    if (!(ATTACHMENT_MIME_TYPES as readonly string[]).includes(file.type)) {
      errors.push(`${name}は PNG / JPEG ではないため添付できません`)
    } else if (file.size === 0) {
      errors.push(`${name}は空のファイルです`)
    } else if (currentCount + accepted.length >= MAX_ATTACHMENTS_PER_TASK) {
      errors.push(`${name}を追加できません。添付は 1 タスクにつき ${MAX_ATTACHMENTS_PER_TASK} 枚までです`)
    } else {
      accepted.push(file)
    }
  }
  return { accepted, errors }
}

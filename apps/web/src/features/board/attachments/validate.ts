import { ATTACHMENT_MIME_TYPES, MAX_ATTACHMENTS_PER_TASK, MAX_ATTACHMENT_BYTES } from '@soma-kanban/shared'

export interface AttachmentCheck {
  accepted: File[]
  /** 弾いたファイルごとの理由。そのまま画面に出せる文面 */
  errors: string[]
}

const BYTES_PER_MB = 1024 * 1024

/**
 * サーバと同じ上限を送信前に見る。サーバが最終判定だが、10MB の本文を送ってから
 * 弾かれるのは無駄なので、枚数・形式・サイズはここで先に落とす。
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
    } else if (file.size > MAX_ATTACHMENT_BYTES) {
      errors.push(`${name}は ${MAX_ATTACHMENT_BYTES / BYTES_PER_MB}MB を超えています（${(file.size / BYTES_PER_MB).toFixed(1)}MB）`)
    } else if (currentCount + accepted.length >= MAX_ATTACHMENTS_PER_TASK) {
      errors.push(`${name}を追加できません。添付は 1 タスクにつき ${MAX_ATTACHMENTS_PER_TASK} 枚までです`)
    } else {
      accepted.push(file)
    }
  }
  return { accepted, errors }
}

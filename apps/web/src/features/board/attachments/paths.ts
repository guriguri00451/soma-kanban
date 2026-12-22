import { API_PATHS, type TaskAttachment } from '@soma-kanban/shared'

/**
 * 添付画像の取得パス。置き換え・元に戻しの前後で同じ URL だと BlobImage が取り直さないので、
 * 版を目印のクエリとして付ける（サーバは無視して、そのときの画像を返す）
 */
export function attachmentImagePath(attachment: TaskAttachment): string {
  const path = API_PATHS.taskAttachment(encodeURIComponent(attachment.taskId), encodeURIComponent(attachment.id))
  return attachment.edited ? `${path}?edited=${attachment.edited.revision}` : path
}

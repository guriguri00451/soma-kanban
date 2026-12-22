import type { Media } from '@soma-kanban/shared'
import type { AggregateSessionStatus } from '../../lib/stores'
import type { TaskStatus } from './task-status'

export interface HintSource {
  progressLine: string
  media: readonly Pick<Media, 'kind'>[]
  sessionStatus: AggregateSessionStatus
}

function mediaSummary(media: HintSource['media']): string {
  const images = media.filter((item) => item.kind === 'image').length
  const videos = media.length - images
  return [images > 0 ? `画像 ${images} 枚` : '', videos > 0 ? `動画 ${videos} 本` : ''].filter(Boolean).join('・')
}

/** 行の右端の一言。出せる情報が無いときは空文字 */
export function taskHint(status: TaskStatus, { progressLine, media, sessionStatus }: HintSource): string {
  if (status === 'waiting') return progressLine || '入力を待っています'
  if (status === 'review') return mediaSummary(media)
  if (status !== 'running') return ''
  if (progressLine) return `いま: ${progressLine}`
  return sessionStatus === 'failed' ? 'セッションが止まっています' : ''
}

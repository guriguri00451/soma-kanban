import type { AggregateSessionStatus } from '../../lib/stores'

export interface StatusView {
  /** 色が見えなくても区別できるよう、形（記号）と文字を必ず持たせる */
  glyph: string
  label: string
}

export const STATUS_VIEWS: Record<Exclude<AggregateSessionStatus, 'none'>, StatusView> = {
  running: { glyph: '●', label: '実行中' },
  waiting: { glyph: '◐', label: '入力待ち' },
  exited: { glyph: '✓', label: '終了' },
  failed: { glyph: '✕', label: 'エラー' },
}

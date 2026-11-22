import type { Stroke } from '@soma-kanban/shared'
import type { Point } from './geometry'

/** スナップショット方式。「すべて消す」も 1 回の取り消しで戻せるようにするため */
export interface StrokeHistory {
  past: Stroke[][]
  present: Stroke[]
  future: Stroke[][]
}

export const emptyHistory = (): StrokeHistory => ({ past: [], present: [], future: [] })

export function addStroke(history: StrokeHistory, stroke: Stroke): StrokeHistory {
  // 取り消したあとに新しく描いたら、やり直しの履歴は捨てる
  return { past: [...history.past, history.present], present: [...history.present, stroke], future: [] }
}

export function undo(history: StrokeHistory): StrokeHistory {
  const previous = history.past[history.past.length - 1]
  if (!previous) return history
  return { past: history.past.slice(0, -1), present: previous, future: [history.present, ...history.future] }
}

export function redo(history: StrokeHistory): StrokeHistory {
  const next = history.future[0]
  if (!next) return history
  return { past: [...history.past, history.present], present: next, future: history.future.slice(1) }
}

export function clearAll(history: StrokeHistory): StrokeHistory {
  if (history.present.length === 0) return history
  return { past: [...history.past, history.present], present: [], future: [] }
}

export const canUndo = (history: StrokeHistory): boolean => history.past.length > 0
export const canRedo = (history: StrokeHistory): boolean => history.future.length > 0

/** 直前の点に近すぎる点は捨てる（フリーハンドの点数を減らして軽くする） */
export function appendThinned(points: Point[], next: Point, minDistance: number): Point[] {
  const last = points[points.length - 1]
  if (last && Math.hypot(next.x - last.x, next.y - last.y) < minDistance) return points
  return [...points, next]
}

/** 間引きで捨てた最後の点を、線の終点として必ず残す（指を離した位置で線が終わるように） */
export function finishThinned(points: Point[], lastRaw: Point): Point[] {
  const last = points[points.length - 1]
  if (last && last.x === lastRaw.x && last.y === lastRaw.y) return points
  return [...points, lastRaw]
}

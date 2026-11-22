import type { Stroke } from '@soma-kanban/shared'
import type { Point } from './geometry'
import { fontSizeFor, TEXT_FONT_FAMILY } from './palette'

/** jsdom の Canvas は動かないので、テストでは偽物を渡せるよう、描画に使うメソッドだけに絞る */
export type DrawingContext = Pick<
  CanvasRenderingContext2D,
  | 'save'
  | 'restore'
  | 'beginPath'
  | 'closePath'
  | 'moveTo'
  | 'lineTo'
  | 'stroke'
  | 'fill'
  | 'arc'
  | 'strokeRect'
  | 'fillText'
  | 'strokeStyle'
  | 'fillStyle'
  | 'lineWidth'
  | 'lineCap'
  | 'lineJoin'
  | 'font'
  | 'textBaseline'
>

const HEAD_ANGLE = Math.PI / 6
const HEAD_MIN_LENGTH = 14

export interface ArrowHead {
  tip: Point
  left: Point
  right: Point
  /** 軸を止める位置（頭の底辺の中央）。太い線が頭の先から突き出ないようにする */
  base: Point
}

export function arrowHead(from: Point, to: Point, width: number): ArrowHead {
  const length = Math.hypot(to.x - from.x, to.y - from.y)
  const angle = Math.atan2(to.y - from.y, to.x - from.x)
  // 短い矢印では頭が軸より長くならないようにする
  const headLength = Math.min(Math.max(width * 4, HEAD_MIN_LENGTH), length)
  const wing = (offset: number): Point => ({
    x: to.x - headLength * Math.cos(angle + offset),
    y: to.y - headLength * Math.sin(angle + offset),
  })
  const baseDistance = headLength * Math.cos(HEAD_ANGLE)
  return {
    tip: to,
    left: wing(-HEAD_ANGLE),
    right: wing(HEAD_ANGLE),
    base: { x: to.x - baseDistance * Math.cos(angle), y: to.y - baseDistance * Math.sin(angle) },
  }
}

function drawPen(ctx: DrawingContext, stroke: Stroke): void {
  const [first, ...rest] = stroke.points
  if (!first) return
  if (rest.length === 0) {
    // 1 点だけ（クリックだけ）でも点が打たれるようにする
    ctx.beginPath()
    ctx.arc(first.x, first.y, stroke.width / 2, 0, Math.PI * 2)
    ctx.fill()
    return
  }
  ctx.beginPath()
  ctx.moveTo(first.x, first.y)
  for (const point of rest) ctx.lineTo(point.x, point.y)
  ctx.stroke()
}

function drawArrow(ctx: DrawingContext, stroke: Stroke): void {
  const [from, to] = stroke.points
  if (!from || !to) return
  if (Math.hypot(to.x - from.x, to.y - from.y) < 1) return
  const head = arrowHead(from, to, stroke.width)
  ctx.beginPath()
  ctx.moveTo(from.x, from.y)
  ctx.lineTo(head.base.x, head.base.y)
  ctx.stroke()
  ctx.beginPath()
  ctx.moveTo(head.tip.x, head.tip.y)
  ctx.lineTo(head.left.x, head.left.y)
  ctx.lineTo(head.right.x, head.right.y)
  ctx.closePath()
  ctx.fill()
}

function drawRect(ctx: DrawingContext, stroke: Stroke): void {
  const [a, b] = stroke.points
  if (!a || !b) return
  ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y))
}

function drawText(ctx: DrawingContext, stroke: Stroke): void {
  const [origin] = stroke.points
  if (!origin || !stroke.text) return
  ctx.font = `${fontSizeFor(stroke.width)}px ${TEXT_FONT_FAMILY}`
  ctx.textBaseline = 'top'
  ctx.fillText(stroke.text, origin.x, origin.y)
}

export function drawStroke(ctx: DrawingContext, stroke: Stroke): void {
  ctx.save()
  ctx.strokeStyle = stroke.color
  ctx.fillStyle = stroke.color
  ctx.lineWidth = stroke.width
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  switch (stroke.tool) {
    case 'pen':
      drawPen(ctx, stroke)
      break
    case 'arrow':
      drawArrow(ctx, stroke)
      break
    case 'rect':
      drawRect(ctx, stroke)
      break
    case 'text':
      drawText(ctx, stroke)
      break
  }
  ctx.restore()
}

export function drawStrokes(ctx: DrawingContext, strokes: readonly Stroke[]): void {
  for (const stroke of strokes) drawStroke(ctx, stroke)
}

import type { Stroke } from '@soma-kanban/shared'
import { describe, expect, it } from 'vitest'
import { fontSizeFor } from './palette'
import { arrowHead, drawStroke, drawStrokes, type DrawingContext } from './render'
import { FakeContext } from './test-support'

const draw = (stroke: Stroke): FakeContext => {
  const ctx = new FakeContext()
  drawStroke(ctx as unknown as DrawingContext, stroke)
  return ctx
}
const base = { color: '#e5322d', width: 6 }

describe('drawStroke', () => {
  it('draws a freehand line through every point with the stroke color and width', () => {
    const ctx = draw({ ...base, tool: 'pen', points: [{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 6 }] })
    expect(ctx.named('moveTo')[0]!.args).toEqual([1, 2])
    expect(ctx.named('lineTo').map((c) => c.args)).toEqual([[3, 4], [5, 6]])
    expect(ctx.named('stroke')[0]).toMatchObject({ strokeStyle: '#e5322d', lineWidth: 6 })
  })

  it('draws a dot for a single-point pen stroke', () => {
    const ctx = draw({ ...base, tool: 'pen', points: [{ x: 10, y: 20 }] })
    expect(ctx.named('arc')[0]!.args).toEqual([10, 20, 3, 0, Math.PI * 2])
    expect(ctx.named('fill')[0]).toMatchObject({ fillStyle: '#e5322d' })
  })

  it('draws a rectangle normalized to its top-left corner regardless of drag direction', () => {
    const ctx = draw({ ...base, tool: 'rect', points: [{ x: 100, y: 80 }, { x: 40, y: 30 }] })
    expect(ctx.named('strokeRect')[0]!.args).toEqual([40, 30, 60, 50])
  })

  it('draws text at the point with a size tied to the stroke width', () => {
    const ctx = draw({ ...base, tool: 'text', points: [{ x: 7, y: 9 }], text: '直して' })
    expect(ctx.named('fillText')[0]).toMatchObject({ args: ['直して', 7, 9], fillStyle: '#e5322d' })
    expect(ctx.named('fillText')[0]!.font).toContain(`${fontSizeFor(6)}px`)
  })

  it('draws nothing for empty text', () => {
    expect(draw({ ...base, tool: 'text', points: [{ x: 7, y: 9 }], text: '' }).named('fillText')).toHaveLength(0)
  })

  it('draws an arrow as a shaft followed by a filled head at the end point', () => {
    const ctx = draw({ ...base, tool: 'arrow', points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] })
    const head = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 6)
    expect(ctx.named('lineTo')[0]!.args).toEqual([head.base.x, head.base.y])
    expect(ctx.named('moveTo')[1]!.args).toEqual([100, 0])
    expect(ctx.named('fill')).toHaveLength(1)
  })

  it('draws nothing for a zero-length arrow', () => {
    expect(draw({ ...base, tool: 'arrow', points: [{ x: 5, y: 5 }, { x: 5, y: 5 }] }).named('stroke')).toHaveLength(0)
  })

  it('isolates each stroke with save and restore so styles do not leak', () => {
    const ctx = draw({ ...base, tool: 'rect', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] })
    expect(ctx.calls[0]!.name).toBe('save')
    expect(ctx.calls.at(-1)!.name).toBe('restore')
  })
})

describe('drawStrokes', () => {
  it('draws strokes in order', () => {
    const ctx = new FakeContext()
    drawStrokes(ctx as unknown as DrawingContext, [
      { ...base, color: '#111111', tool: 'rect', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
      { ...base, color: '#222222', tool: 'rect', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
    ])
    expect(ctx.named('strokeRect').map((c) => c.strokeStyle)).toEqual(['#111111', '#222222'])
  })
})

describe('arrowHead', () => {
  it('places the wings symmetrically 30 degrees either side of the shaft', () => {
    const head = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 5)
    const length = 20
    expect(head.tip).toEqual({ x: 100, y: 0 })
    expect(head.left.x).toBeCloseTo(100 - length * Math.cos(Math.PI / 6))
    expect(Math.abs(head.left.y)).toBeCloseTo(length * Math.sin(Math.PI / 6))
    expect(head.right.x).toBeCloseTo(head.left.x)
    expect(head.right.y).toBeCloseTo(-head.left.y)
  })

  it('rotates with the arrow direction', () => {
    const head = arrowHead({ x: 0, y: 0 }, { x: 0, y: 100 }, 5)
    expect(head.left.y).toBeLessThan(100)
    expect(head.left.x).toBeCloseTo(-head.right.x)
  })

  it('never makes the head longer than a short arrow', () => {
    const head = arrowHead({ x: 0, y: 0 }, { x: 10, y: 0 }, 10)
    expect(Math.hypot(head.left.x - 10, head.left.y)).toBeLessThanOrEqual(10)
  })

  it('stops the shaft inside the head so a thick line does not poke past the tip', () => {
    const head = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 5)
    expect(head.base.x).toBeLessThan(100)
    expect(head.base.y).toBeCloseTo(0)
  })
})

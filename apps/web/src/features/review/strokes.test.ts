import type { Stroke } from '@soma-kanban/shared'
import { describe, expect, it } from 'vitest'
import { addStroke, appendThinned, canRedo, canUndo, clearAll, emptyHistory, finishThinned, redo, undo } from './strokes'

const stroke = (label: string): Stroke => ({ tool: 'text', color: '#000', width: 3, points: [{ x: 0, y: 0 }], text: label })
const labels = (strokes: Stroke[]) => strokes.map((s) => s.text)

describe('stroke history', () => {
  it('adds a stroke to the end', () => {
    const history = addStroke(addStroke(emptyHistory(), stroke('a')), stroke('b'))
    expect(labels(history.present)).toEqual(['a', 'b'])
  })

  it('undoes the last stroke and redoes it', () => {
    const added = addStroke(addStroke(emptyHistory(), stroke('a')), stroke('b'))
    const undone = undo(added)
    expect(labels(undone.present)).toEqual(['a'])
    expect(labels(redo(undone).present)).toEqual(['a', 'b'])
  })

  it('discards the redo history when a new stroke is drawn after an undo', () => {
    const undone = undo(addStroke(addStroke(emptyHistory(), stroke('a')), stroke('b')))
    const redrawn = addStroke(undone, stroke('c'))
    expect(canRedo(redrawn)).toBe(false)
    expect(labels(redrawn.present)).toEqual(['a', 'c'])
  })

  it('clears everything, and one undo brings it all back', () => {
    const added = addStroke(addStroke(emptyHistory(), stroke('a')), stroke('b'))
    const cleared = clearAll(added)
    expect(cleared.present).toEqual([])
    expect(labels(undo(cleared).present)).toEqual(['a', 'b'])
  })

  it('treats undo, redo and clear on an empty history as no-ops', () => {
    const empty = emptyHistory()
    expect(undo(empty)).toBe(empty)
    expect(redo(empty)).toBe(empty)
    expect(clearAll(empty)).toBe(empty)
    expect(canUndo(empty)).toBe(false)
  })
})

describe('freehand thinning', () => {
  it('drops points closer than the minimum distance to the previous point', () => {
    let points = [{ x: 0, y: 0 }]
    points = appendThinned(points, { x: 1, y: 0 }, 5)
    points = appendThinned(points, { x: 6, y: 0 }, 5)
    expect(points).toEqual([
      { x: 0, y: 0 },
      { x: 6, y: 0 },
    ])
  })

  it('keeps a point exactly at the minimum distance', () => {
    expect(appendThinned([{ x: 0, y: 0 }], { x: 5, y: 0 }, 5)).toHaveLength(2)
  })

  it('always keeps the final raw point so the line ends where the pointer was released', () => {
    const thinned = appendThinned([{ x: 0, y: 0 }], { x: 1, y: 0 }, 5)
    expect(finishThinned(thinned, { x: 1, y: 0 }).at(-1)).toEqual({ x: 1, y: 0 })
  })

  it('does not duplicate the final point when it was already kept', () => {
    const points = [{ x: 0, y: 0 }, { x: 9, y: 0 }]
    expect(finishThinned(points, { x: 9, y: 0 })).toHaveLength(2)
  })
})

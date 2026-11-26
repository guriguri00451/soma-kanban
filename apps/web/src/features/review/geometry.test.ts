import { describe, expect, it } from 'vitest'
import { fitScale, toDisplayPoint, toImagePoint } from './geometry'

const CANVAS = { width: 1000, height: 500 }

describe('toImagePoint', () => {
  it('maps a pointer on a canvas shrunk to half size back to original pixels', () => {
    const rect = { left: 100, top: 50, width: 500, height: 250 }
    expect(toImagePoint(350, 175, rect, CANVAS.width, CANVAS.height)).toEqual({ x: 500, y: 250 })
  })

  it('maps a pointer on a canvas enlarged to double size back to original pixels', () => {
    const rect = { left: 0, top: 0, width: 2000, height: 1000 }
    expect(toImagePoint(400, 600, rect, CANVAS.width, CANVAS.height)).toEqual({ x: 200, y: 300 })
  })

  it('stays correct when the canvas has scrolled partly out of the viewport', () => {
    // スクロールで left/top が負になっても、rect を毎回引けばずれない
    const rect = { left: -200, top: -100, width: 500, height: 250 }
    expect(toImagePoint(50, 25, rect, CANVAS.width, CANVAS.height)).toEqual({ x: 500, y: 250 })
  })

  it('maps the top-left corner to 0,0 and the bottom-right corner to the canvas size', () => {
    const rect = { left: 10, top: 20, width: 400, height: 200 }
    expect(toImagePoint(10, 20, rect, CANVAS.width, CANVAS.height)).toEqual({ x: 0, y: 0 })
    expect(toImagePoint(410, 220, rect, CANVAS.width, CANVAS.height)).toEqual({ x: 1000, y: 500 })
  })

  it('clamps points outside the frame (pointer capture) to the canvas edge', () => {
    const rect = { left: 10, top: 20, width: 400, height: 200 }
    expect(toImagePoint(-500, 9999, rect, CANVAS.width, CANVAS.height)).toEqual({ x: 0, y: 500 })
  })

  it('returns the origin when the canvas has no size yet', () => {
    expect(toImagePoint(5, 5, { left: 0, top: 0, width: 0, height: 0 }, CANVAS.width, CANVAS.height)).toEqual({ x: 0, y: 0 })
  })
})

describe('toDisplayPoint', () => {
  it('is the inverse of toImagePoint relative to the canvas origin', () => {
    const rect = { left: 100, top: 50, width: 500, height: 250 }
    expect(toDisplayPoint({ x: 500, y: 250 }, rect, CANVAS.width, CANVAS.height)).toEqual({ x: 250, y: 125 })
  })
})

describe('fitScale', () => {
  it('shrinks to fit the tighter of the two axes', () => {
    expect(fitScale(500, 500, 1000, 500)).toBe(0.5)
  })

  it('never enlarges beyond 100%', () => {
    expect(fitScale(4000, 4000, 1000, 500)).toBe(1)
  })

  it('returns 100% while the container is not measured yet', () => {
    expect(fitScale(0, 0, 1000, 500)).toBe(1)
  })
})

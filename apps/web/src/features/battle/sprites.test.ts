import { describe, expect, it } from 'vitest'
import { CHARACTERS } from './battle-model'
import { heroSpriteIdFor, minionSpriteIdFor, scaleGrid, SPRITES } from './sprites'

describe('SPRITES', () => {
  it.each(Object.entries(SPRITES))('%s is a rectangular grid that only uses palette numbers', (_id, sprite) => {
    if (sprite.kind !== 'pixels') return
    const width = sprite.grid[0]!.length
    expect(sprite.grid.every((row) => row.length === width)).toBe(true)
    const used = new Set(sprite.grid.join('').replaceAll('.', ''))
    for (const cell of used) expect(Number(cell)).toBeLessThanOrEqual(sprite.palette.length)
  })

  it('has a hero sprite for every character', () => {
    for (const character of CHARACTERS) expect(heroSpriteIdFor(character.id)).toBe(`hero-${character.id}`)
  })

  it('is deterministic for a task id', () => {
    expect(minionSpriteIdFor('t-1')).toBe(minionSpriteIdFor('t-1'))
  })
})

describe('scaleGrid', () => {
  it('doubles both directions', () => {
    expect(scaleGrid(['1.', '.2'], 2)).toEqual(['11..', '11..', '..22', '..22'])
  })
})

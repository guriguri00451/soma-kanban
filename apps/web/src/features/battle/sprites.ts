/**
 * 仮のドット絵。グリッドの文字 `.` は透明、`1`〜`9` は palette の番号（1 始まり）。
 * 色は tokens.css の `--sprite-*` を参照するので、スキンを替えても絵がテーマに馴染む。
 * 絵はすべてオリジナル。画像に差し替えるときは SPRITES の該当エントリを `kind: 'image'` にする。
 */
export interface PixelSprite {
  kind: 'pixels'
  grid: readonly string[]
  /** palette[0] が番号 1 の色（CSS の色）。 */
  palette: readonly string[]
}

export interface ImageSprite {
  kind: 'image'
  src: string
  width: number
  height: number
}

export type SpriteDef = PixelSprite | ImageSprite

const c = (name: string) => `var(--sprite-${name})`

// 勇者風の 16x16 を全員で共有し、髪と服の色だけ替える（絵の量を抑えつつ見分けを付ける）。1=髪 2=肌 3=服 4=縁取り 5=靴 6=目
const HERO_GRID = [
  '................',
  '.....111111.....',
  '....11111111....',
  '...1111111111...',
  '...1122222211...',
  '...1262222621...',
  '...1222222221...',
  '....22222222....',
  '.....222222.....',
  '....33333333....',
  '...3333333333...',
  '...2333333332...',
  '...2333333332...',
  '....33444433....',
  '....33....33....',
  '....55....55....',
]

const hero = (hair: string, cloth: string, trim: string, boot: string): PixelSprite => ({
  kind: 'pixels',
  grid: HERO_GRID,
  palette: [hair, c('skin'), cloth, trim, boot, c('ink')],
})

const SLIME_GRID = [
  '................',
  '................',
  '................',
  '................',
  '.....111111.....',
  '...1111111111...',
  '..111222222111..',
  '..112222222211..',
  '.11223322332211.',
  '.11223322332211.',
  '.11222222222211.',
  '.11222444422211.',
  '.11122222222111.',
  '..111111111111..',
  '...1111111111...',
  '................',
]

const IMP_GRID = [
  '................',
  '..1..........1..',
  '..11........11..',
  '..111......111..',
  '...1111111111...',
  '...1222222221...',
  '..122322223221..',
  '..122322223221..',
  '..122222222221..',
  '...1224444221...',
  '...1122222211...',
  '....11111111....',
  '...1.1....1.1...',
  '..11.11..11.11..',
  '..1...1..1...1..',
  '................',
]

// ボス用の 12x12。scaleGrid で 2 倍にして 24x24 として使う
const BOSS_BASE_GRID = [
  '.1........1.',
  '.11......11.',
  '.111....111.',
  '..11111111..',
  '.1122222211.',
  '112232232211',
  '112222222211',
  '112244442211',
  '112222222211',
  '.1122222211.',
  '..11.11.11..',
  '.11..11..11.',
]

export function scaleGrid(grid: readonly string[], factor: number): string[] {
  return grid.flatMap((row) => {
    const wide = Array.from(row, (cell) => cell.repeat(factor)).join('')
    return Array<string>(factor).fill(wide)
  })
}

const enemy = (grid: readonly string[], body: string, face: string, accent: string): PixelSprite => ({
  kind: 'pixels',
  grid,
  // 1=体 2=顔 3=目 4=口/ツノの影
  palette: [body, face, c('ink'), accent],
})

const SPRITE_DEFS = {
  'hero-kai': hero(c('brown'), c('blue'), c('yellow'), c('brown')),
  'hero-mira': hero(c('pink'), c('red'), c('white'), c('brown')),
  'hero-ren': hero(c('gray'), c('green'), c('yellow'), c('brown')),
  'hero-sora': hero(c('yellow'), c('purple'), c('white'), c('brown')),
  'slime-green': enemy(SLIME_GRID, c('green'), c('white'), c('ink')),
  'slime-blue': enemy(SLIME_GRID, c('blue'), c('white'), c('ink')),
  'imp-red': enemy(IMP_GRID, c('red'), c('pink'), c('ink')),
  'imp-purple': enemy(IMP_GRID, c('purple'), c('pink'), c('ink')),
  boss: enemy(scaleGrid(BOSS_BASE_GRID, 2), c('purple'), c('pink'), c('yellow')),
} as const satisfies Record<string, SpriteDef>

export type SpriteId = keyof typeof SPRITE_DEFS

/** 絵を画像へ差し替えるときは、ここではなく SPRITE_DEFS の該当エントリを書き換える（型は両方を受ける） */
export const SPRITES: Record<SpriteId, SpriteDef> = SPRITE_DEFS

const MINION_SPRITE_IDS: readonly SpriteId[] = ['slime-green', 'slime-blue', 'imp-red', 'imp-purple']

/** 同じタスクは再描画しても同じ見た目になるよう、id から決める */
export function minionSpriteIdFor(taskId: string): SpriteId {
  let hash = 0
  for (const char of taskId) hash = (hash * 31 + char.codePointAt(0)!) >>> 0
  return MINION_SPRITE_IDS[hash % MINION_SPRITE_IDS.length]!
}

export function heroSpriteIdFor(characterId: string): SpriteId {
  const id = `hero-${characterId}`
  return id in SPRITES ? (id as SpriteId) : 'hero-kai'
}

import type { Session, Task, TaskColumn } from '@soma-kanban/shared'
import { describe, expect, it } from 'vitest'
import {
  buildDefeatedTasks,
  buildEnemies,
  buildParty,
  characterAssignments,
  CHARACTERS,
  hpPercentOf,
  paginate,
  partyStateOf,
  PARTY_LIMIT,
} from './battle-model'

const NOW = '2026-01-01T09:00:00.000Z'

function task(id: string, partial: Partial<Task> = {}): Task {
  return { id, projectId: 'p', title: id, description: '', column: 'todo', order: 0, manualOverride: false, createdAt: NOW, updatedAt: NOW, ...partial }
}

function session(id: string, taskId: string, partial: Partial<Session> = {}): Session {
  return { id, taskId, presetId: 'preset', status: 'running', startedAt: NOW, ...partial } as Session
}

describe('hpPercentOf', () => {
  it.each<[TaskColumn, number]>([
    ['todo', 100],
    ['in_progress', 60],
    ['review', 15],
    ['done', 0],
  ])('maps %s to %i%%', (column, expected) => {
    expect(hpPercentOf(column)).toBe(expected)
  })
})

describe('buildEnemies', () => {
  it('excludes done tasks and tasks of other projects', () => {
    const enemies = buildEnemies([task('a'), task('b', { column: 'done' }), task('c', { projectId: 'other' })], 'p')
    expect(enemies.map((enemy) => enemy.task.id)).toEqual(['a'])
  })

  it('marks a task that has children as the boss and the children as minions', () => {
    const enemies = buildEnemies([task('parent', { column: 'in_progress' }), task('child', { parentId: 'parent' })], 'p')
    expect(enemies.map((enemy) => [enemy.task.id, enemy.isBoss])).toEqual([
      ['parent', true],
      ['child', false],
    ])
  })

  it('keeps a boss even when all of its children are already done', () => {
    const enemies = buildEnemies([task('parent'), task('child', { parentId: 'parent', column: 'done' })], 'p')
    expect(enemies).toMatchObject([{ task: { id: 'parent' }, isBoss: true }])
  })

  it('lists children right after their boss regardless of column order', () => {
    const enemies = buildEnemies(
      [task('solo', { order: 0 }), task('boss', { column: 'review' }), task('kid', { parentId: 'boss', column: 'todo' })],
      'p',
    )
    expect(enemies.map((enemy) => enemy.task.id)).toEqual(['solo', 'boss', 'kid'])
  })

  it('treats a child whose parent is done as a standalone minion', () => {
    const enemies = buildEnemies([task('parent', { column: 'done' }), task('child', { parentId: 'parent' })], 'p')
    expect(enemies.map((enemy) => [enemy.task.id, enemy.isBoss])).toEqual([['child', false]])
  })

  it('attaches the hp percent of the column', () => {
    const enemies = buildEnemies([task('a', { column: 'review' })], 'p')
    expect(enemies[0]?.hpPercent).toBe(15)
  })
})

describe('buildDefeatedTasks', () => {
  it('returns done tasks of the project, newest first', () => {
    const defeated = buildDefeatedTasks(
      [
        task('old', { column: 'done', updatedAt: '2026-01-01T00:00:00.000Z' }),
        task('new', { column: 'done', updatedAt: '2026-02-01T00:00:00.000Z' }),
        task('alive'),
      ],
      'p',
    )
    expect(defeated.map((entry) => entry.id)).toEqual(['new', 'old'])
  })
})

describe('paginate', () => {
  const items = Array.from({ length: 8 }, (_, index) => index)

  it('returns one page with nothing hidden when the items fit', () => {
    expect(paginate([1, 2, 3], 0)).toEqual({ items: [1, 2, 3], page: 0, pageCount: 1, hiddenCount: 0 })
  })

  it('hides the rest of the items on the first page', () => {
    expect(paginate(items, 0)).toMatchObject({ items: [0, 1, 2, 3, 4, 5], pageCount: 2, hiddenCount: 2 })
  })

  it('shows the remainder on the last page', () => {
    expect(paginate(items, 1)).toMatchObject({ items: [6, 7], page: 1, hiddenCount: 6 })
  })

  it('clamps an out-of-range page', () => {
    expect(paginate(items, 99).page).toBe(1)
    expect(paginate(items, -3).page).toBe(0)
  })

  it('has one empty page for no items', () => {
    expect(paginate([], 0)).toEqual({ items: [], page: 0, pageCount: 1, hiddenCount: 0 })
  })

  it('treats exactly the page size as a single page', () => {
    expect(paginate([1, 2, 3, 4, 5, 6], 0).pageCount).toBe(1)
  })
})

describe('partyStateOf', () => {
  it.each<[Pick<Session, 'status' | 'exitCode'>, string]>([
    [{ status: 'starting' }, 'fighting'],
    [{ status: 'running' }, 'fighting'],
    [{ status: 'waiting' }, 'waiting'],
    [{ status: 'exited', exitCode: 0 }, 'victory'],
    [{ status: 'exited', exitCode: 1 }, 'down'],
    [{ status: 'orphaned' }, 'down'],
  ])('maps %o to %s', (input, expected) => {
    expect(partyStateOf(input)).toBe(expected)
  })
})

describe('characterAssignments', () => {
  it('assigns characters in sorted-id order regardless of input order', () => {
    const forward = characterAssignments(['s-b', 's-a', 's-c'])
    expect(forward.get('s-a')).toBe(CHARACTERS[0])
    expect(forward.get('s-b')).toBe(CHARACTERS[1])
    expect(forward.get('s-c')).toBe(CHARACTERS[2])
    expect(characterAssignments(['s-c', 's-a', 's-b']).get('s-b')).toBe(CHARACTERS[1])
  })

  it('wraps around when there are more sessions than characters', () => {
    const ids = Array.from({ length: CHARACTERS.length + 1 }, (_, index) => `s-${index}`)
    expect(characterAssignments(ids).get(ids.at(-1)!)).toBe(CHARACTERS[0])
  })
})

describe('buildParty', () => {
  it('keeps only the latest session of each task', () => {
    const party = buildParty(
      [task('t', { column: 'in_progress' })],
      [session('s-old', 't', { status: 'exited', exitCode: 1, startedAt: '2026-01-01T00:00:00.000Z' }), session('s-new', 't', { startedAt: '2026-01-02T00:00:00.000Z' })],
      'p',
    )
    expect(party.map((member) => [member.session.id, member.state])).toEqual([['s-new', 'fighting']])
  })

  it('leaves out sessions of done tasks and of other projects', () => {
    const party = buildParty(
      [task('t1', { column: 'done' }), task('t2', { projectId: 'other' }), task('t3')],
      [session('s1', 't1'), session('s2', 't2'), session('s3', 't3')],
      'p',
    )
    expect(party.map((member) => member.session.id)).toEqual(['s3'])
  })

  it('caps the party size', () => {
    const tasks = Array.from({ length: PARTY_LIMIT + 2 }, (_, index) => task(`t${index}`))
    const sessions = tasks.map((entry, index) => session(`s${index}`, entry.id))
    expect(buildParty(tasks, sessions, 'p')).toHaveLength(PARTY_LIMIT)
  })

  it('does not reshuffle characters when another task is the one displayed', () => {
    const tasks = [task('t1'), task('t2', { column: 'done' })]
    const party = buildParty(tasks, [session('s-a', 't2'), session('s-b', 't1')], 'p')
    // s-a は done なので出ないが、割り当ては s-a を含めた並びで決まる
    expect(party[0]?.character).toBe(CHARACTERS[1])
  })
})

import type { Project, Task } from '@soma-kanban/shared'
import { describe, expect, it } from 'vitest'
import { formatNavHash, initialNav, openTask, parseNavHash, reconcileNav, selectProject, selectTab, selectTask, type NavState } from './nav'

const state = (partial: Partial<NavState> = {}): NavState => ({ ...initialNav(), ...partial })
const project = (id: string, isActive = true): Project => ({ id, name: id, path: `/p/${id}`, source: 'manual', isActive })

describe('formatNavHash / parseNavHash', () => {
  it.each<[NavState, string]>([
    [state(), '#/p/all/tasks'],
    [state({ projectId: 'p-1', tab: 'chat' }), '#/p/p-1/chat'],
    [state({ projectId: 'p-1', taskId: 't-1' }), '#/p/p-1/tasks/t/t-1'],
    [state({ taskId: 'a/b c' }), '#/p/all/tasks/t/a%2Fb%20c'],
  ])('%o と %s が往復する', (nav, hash) => {
    expect(formatNavHash(nav)).toBe(hash)
    expect(parseNavHash(hash)).toEqual(nav)
  })

  it.each(['', '#', '#/compose', '#/p/all', '#/p/p-1/board', '#/p/p-1/tasks/t/', '#/p/p-1/tasks/x/t-1', '#/p/%E0%A4%A/tasks'])(
    '解釈できない %s は既定の状態にする',
    (hash) => {
      expect(parseNavHash(hash)).toEqual(initialNav())
    },
  )
})

describe('nav の遷移', () => {
  const current = state({ projectId: 'p-1', tab: 'chat', taskId: 't-1' })

  it('別のプロジェクトを選ぶとタブは保ち、タスクの選択を外す', () => {
    expect(selectProject(current, 'p-2')).toEqual(state({ projectId: 'p-2', tab: 'chat' }))
  })

  it('同じプロジェクトを選び直しても状態を変えない', () => {
    expect(selectProject(current, 'p-1')).toBe(current)
  })

  it('タブを選んでもタスクの選択は残る', () => {
    expect(selectTab(current, 'tasks')).toEqual({ ...current, tab: 'tasks' })
  })

  it('タスクを選ぶ・外すはプロジェクトを変えない', () => {
    expect(selectTask(current, null)).toEqual({ ...current, taskId: null })
  })

  it('タスクを開くと、そのプロジェクトの一覧タブへ移る', () => {
    const task = { id: 't-9', projectId: 'p-2' } as Task
    expect(openTask(task)).toEqual(state({ projectId: 'p-2', taskId: 't-9' }))
  })
})

describe('reconcileNav', () => {
  const projects = [project('p-1'), project('p-off', false)]

  it.each(['p-gone', 'p-off'])('選べないプロジェクト %s は「すべて」に戻し、タスクは残す', (projectId) => {
    expect(reconcileNav(state({ projectId, taskId: 't-1' }), projects)).toEqual(state({ taskId: 't-1' }))
  })

  it('読み込み前（プロジェクトが空）は変えない', () => {
    const current = state({ projectId: 'p-1' })
    expect(reconcileNav(current, [])).toBe(current)
  })
})

import { describe, expect, it } from 'vitest'
import { PLAN_END_MARKER, PLAN_START_MARKER } from '@soma-kanban/shared'
import { buildCoordinatorPrompt } from './coordinator-prompt.js'

const task = { id: 'task-1', title: '認証を直す', description: '色を\n青にする' }
const build = (overrides: Partial<Parameters<typeof buildCoordinatorPrompt>[0]> = {}) =>
  buildCoordinatorPrompt({ task, presets: { worker: 'preset-w', investigator: 'preset-i' }, ...overrides })

describe('buildCoordinatorPrompt', () => {
  it('is a single line so the PTY does not treat it as multiple Enter presses', () => {
    expect(build()).not.toMatch(/[\r\n]/)
  })

  it('points the parent at its own children API paths', () => {
    const prompt = build()
    expect(prompt).toContain('$SOMA_KANBAN_URL/api/tasks/task-1/children')
    expect(prompt).toContain('/api/tasks/task-1/orchestration/merge')
  })

  it('contains no Orca CLI references', () => {
    expect(build()).not.toContain('orca orchestration')
  })

  it('states the parallel limit, retry limit and blocked stop threshold', () => {
    const prompt = build()
    expect(prompt).toContain('最大 3 体')
    expect(prompt).toContain('最大 4 回')
    expect(prompt).toContain('blocked が 3 つたまったら')
  })

  it('forbids pushing and merging into main', () => {
    expect(build()).toContain('main へのマージと push は絶対にしない')
  })

  it('tells the parent to restate the child prohibitions every time', () => {
    expect(build()).toContain('禁止事項を毎回そのまま全文で伝える: git push')
  })

  it('appends the task title and description as the request, with newlines flattened', () => {
    expect(build().endsWith('【今回の依頼】認証を直す 色を 青にする')).toBe(true)
  })

  it('asks the human when the request is empty', () => {
    expect(build({ task: { id: 'task-1', title: '', description: '' } })).toContain('何をしたいか人間に聞く')
  })

  it('tells the parent to ask for settings when a preset slot is unset', () => {
    expect(build({ presets: {} })).toContain('worker=未設定')
  })

  it('tells the parent to write its plan into the plan API and stop for approval', () => {
    const prompt = build()
    expect(prompt).toContain('-X PUT')
    expect(prompt).toContain('$SOMA_KANBAN_URL/api/tasks/task-1/plan')
    expect(prompt).toContain('承認を得るまで子を作らない')
  })

  it('tells the parent to re-read the plan before creating children and not to rewrite it after approval', () => {
    const prompt = build()
    expect(prompt).toContain('子を作る前に必ず計画欄を読み直し')
    expect(prompt).toContain('承認後は計画欄を書き換えない')
  })

  it('leaves the plan section out of the request so it is read from the API instead', () => {
    const description = `色を\n青にする\n\n${PLAN_START_MARKER}\n### T-001 古い計画\n${PLAN_END_MARKER}`
    const prompt = build({ task: { id: 'task-1', title: '認証を直す', description } })
    expect(prompt.endsWith('【今回の依頼】認証を直す 色を 青にする')).toBe(true)
  })

  it('keeps the rules intact even when the request is huge', () => {
    const prompt = build({ task: { id: 'task-1', title: 'x'.repeat(50_000), description: '' } })
    expect(prompt).toContain('main へのマージと push は絶対にしない')
  })
})

describe('buildCoordinatorPrompt models', () => {
  it('mentions the fixed model next to the preset', () => {
    expect(build({ models: { worker: 'sonnet' } })).toContain('worker=preset-w（モデル sonnet 固定')
  })

  it('does not mention a model when none is given', () => {
    expect(build()).not.toContain('モデル ')
  })
})

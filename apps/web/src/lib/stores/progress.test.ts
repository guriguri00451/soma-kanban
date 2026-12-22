import { describe, expect, it } from 'vitest'
import { ProgressStore } from './progress.svelte'

describe('ProgressStore', () => {
  it('keeps the latest line per task', () => {
    const store = new ProgressStore()
    store.handleMessage({ type: 'task:progress', taskId: 't1', line: 'editing a.ts' })
    store.handleMessage({ type: 'task:progress', taskId: 't2', line: 'running tests' })
    store.handleMessage({ type: 'task:progress', taskId: 't1', line: 'editing b.ts' })

    expect([store.lineFor('t1'), store.lineFor('t2')]).toEqual(['editing b.ts', 'running tests'])
  })

  it('clears the line when an empty line arrives', () => {
    const store = new ProgressStore()
    store.handleMessage({ type: 'task:progress', taskId: 't1', line: 'editing a.ts' })
    store.handleMessage({ type: 'task:progress', taskId: 't1', line: '' })

    expect(store.lineFor('t1')).toBe('')
  })

  it('keeps sessionId and permission with the line', () => {
    const store = new ProgressStore()
    store.handleMessage({ type: 'task:progress', taskId: 't1', line: 'Do you want to proceed?', sessionId: 's1', permission: true })

    expect(store.entryFor('t1')).toEqual({ line: 'Do you want to proceed?', sessionId: 's1', permission: true })
  })

  it('returns an empty string for an unknown task', () => {
    expect(new ProgressStore().lineFor('nope')).toBe('')
  })

  it('ignores other message types', () => {
    const store = new ProgressStore()
    store.handleMessage({ type: 'notify', title: 'x', body: 'y', level: 'info' })

    expect(store.entries).toEqual({})
  })
})

import type { Session, Task } from '@soma-kanban/shared'
import { describe, expect, it } from 'vitest'
import { describeEvent, diffSnapshots, takeSnapshot, textLength, typedText } from './battle-events'

const NOW = '2026-01-01T09:00:00.000Z'
const task = (id: string, column: Task['column'] = 'todo'): Task => ({
  id, projectId: 'p', title: `タスク${id}`, description: '', column, order: 0, manualOverride: false, createdAt: NOW, updatedAt: NOW,
})
const session = (id: string, status: Session['status'], exitCode?: number): Session =>
  ({ id, taskId: 't', presetId: 'x', status, exitCode, startedAt: NOW }) as Session

const diff = (before: Session[], after: Session[], tasksBefore = [task('t')], tasksAfter = tasksBefore) =>
  diffSnapshots(takeSnapshot(tasksBefore, before), takeSnapshot(tasksAfter, after))

describe('diffSnapshots', () => {
  it('reports nothing when nothing changed', () => {
    expect(diff([session('s', 'running')], [session('s', 'running')])).toEqual([])
  })

  it('reports a column move', () => {
    expect(diff([], [], [task('t')], [task('t', 'review')])).toEqual([{ kind: 'task-moved', taskId: 't', to: 'review' }])
  })

  it('does not report a task that is new in the snapshot', () => {
    expect(diff([], [], [], [task('t')])).toEqual([])
  })

  it('reports a newly started session', () => {
    expect(diff([], [session('s', 'running')])).toEqual([{ kind: 'session-started', sessionId: 's', taskId: 't' }])
  })

  it('does not report a start when a waiting session resumes', () => {
    expect(diff([session('s', 'waiting')], [session('s', 'running')])).toEqual([])
  })

  it('reports a start when a finished session is restarted', () => {
    expect(diff([session('s', 'exited', 0)], [session('s', 'running')])).toEqual([{ kind: 'session-started', sessionId: 's', taskId: 't' }])
  })

  it('reports waiting', () => {
    expect(diff([session('s', 'running')], [session('s', 'waiting')])).toEqual([{ kind: 'session-waiting', sessionId: 's', taskId: 't' }])
  })

  it('reports exit code 0 as cleared and others as failed', () => {
    expect(diff([session('s', 'running')], [session('s', 'exited', 0)])[0]?.kind).toBe('session-cleared')
    expect(diff([session('s', 'running')], [session('s', 'exited', 2)])[0]?.kind).toBe('session-failed')
  })

  it('reports an orphaned session as failed', () => {
    expect(diff([session('s', 'running')], [session('s', 'orphaned')])[0]?.kind).toBe('session-failed')
  })
})

describe('describeEvent', () => {
  const context = { titleOf: (id: string) => (id === 't' ? 'タイトル画面' : undefined), nameOf: (id: string) => (id === 's' ? 'カイ' : undefined) }

  it('builds fixed sentences from the event', () => {
    expect(describeEvent({ kind: 'session-started', sessionId: 's', taskId: 't' }, context)).toBe('カイは タイトル画面に こうげきを しかけた！')
    expect(describeEvent({ kind: 'task-moved', taskId: 't', to: 'done' }, context)).toBe('タイトル画面を たおした！')
    expect(describeEvent({ kind: 'task-moved', taskId: 't', to: 'review' }, context)).toBe('タイトル画面は Reviewへ うつった！')
  })

  it('falls back to generic names when the task or character is unknown', () => {
    expect(describeEvent({ kind: 'session-failed', sessionId: 'zz', taskId: 'zz' }, context)).toBe('なかまは てきとの たたかいで たおれてしまった…')
  })
})

describe('typedText', () => {
  it('reveals the text one code point at a time', () => {
    expect(typedText('こうげき', 2)).toBe('こう')
    expect(typedText('こうげき', 0)).toBe('')
    expect(typedText('こうげき', 99)).toBe('こうげき')
  })

  it('does not split a surrogate pair', () => {
    expect(typedText('😀a', 1)).toBe('😀')
    expect(textLength('😀a')).toBe(2)
  })
})

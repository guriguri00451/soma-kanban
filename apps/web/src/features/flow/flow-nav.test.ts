import { describe, expect, it } from 'vitest'
import {
  formatFlowHash,
  goToStage,
  initialFlowNav,
  navigateFromNotification,
  openTaskInStage,
  parseFlowHash,
  stageForNotification,
  toggleBoard,
} from './flow-nav'

describe('flow-nav', () => {
  it('goToStage keeps the task and leaves board mode', () => {
    const next = goToStage({ stage: 'run', taskId: 't1', isBoard: true }, 'review')
    expect(next).toEqual({ stage: 'review', taskId: 't1', isBoard: false })
  })

  it('goToStage drops the task when moving to compose', () => {
    expect(goToStage({ stage: 'run', taskId: 't1', isBoard: false }, 'compose').taskId).toBeNull()
  })

  it('toggleBoard keeps stage and task so the user can come back', () => {
    const state = { stage: 'run' as const, taskId: 't1', isBoard: false }
    expect(toggleBoard(toggleBoard(state))).toEqual(state)
  })

  it('formatFlowHash and parseFlowHash round-trip a task id with special characters', () => {
    const state = openTaskInStage('review', 'a/b c')
    expect(parseFlowHash(formatFlowHash(state))).toEqual(state)
  })

  it('round-trips the board and a taskless stage', () => {
    expect(parseFlowHash(formatFlowHash({ stage: 'run', taskId: 't1', isBoard: true })).isBoard).toBe(true)
    expect(parseFlowHash('#/done')).toEqual({ stage: 'done', taskId: null, isBoard: false })
  })

  it('parseFlowHash falls back to the initial state for empty or unknown hashes', () => {
    expect(parseFlowHash('')).toEqual(initialFlowNav())
    expect(parseFlowHash('#/nope/t1')).toEqual(initialFlowNav())
  })

  it('parseFlowHash ignores a malformed escape in the task id', () => {
    expect(parseFlowHash('#/run/%E0%A4%A')).toEqual({ stage: 'run', taskId: null, isBoard: false })
  })

  it('maps notification levels to the stage to jump to', () => {
    expect(stageForNotification('success')).toBe('review')
    expect(stageForNotification('warning')).toBe('run')
    expect(stageForNotification('error')).toBe('run')
    expect(stageForNotification(undefined)).toBe('run')
  })

  it('navigateFromNotification selects the task and leaves the board', () => {
    expect(navigateFromNotification('t9', 'success')).toEqual({ stage: 'review', taskId: 't9', isBoard: false })
  })
})

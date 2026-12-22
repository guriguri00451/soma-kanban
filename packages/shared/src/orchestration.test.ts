import { describe, expect, it } from 'vitest'
import { API_PATHS } from './api.js'
import { isChildTaskRole, isOrchestrationState, isTaskRole } from './models.js'
import {
  MAX_WORK_NAME_LENGTH,
  ORCHESTRATION_PRESET_SLOTS,
  RECOMMENDED_MODEL_FAMILIES,
  applyModelToArgs,
  integrationBranchName,
  isOrchestrationPresetSlot,
  isValidModelName,
  isValidWorkName,
  supportsModelOverride,
} from './orchestration.js'

describe('role / state guards', () => {
  it.each(['coordinator', 'worker', 'investigator'])('isTaskRole accepts %s', (role) => {
    expect(isTaskRole(role)).toBe(true)
  })
  it.each(['boss', '', undefined, null, 1])('isTaskRole rejects %j', (role) => {
    expect(isTaskRole(role)).toBe(false)
  })
  it('isChildTaskRole rejects coordinator', () => {
    expect(isChildTaskRole('coordinator')).toBe(false)
    expect(isChildTaskRole('worker')).toBe(true)
  })
  it('isOrchestrationState accepts blocked and rejects unknown', () => {
    expect(isOrchestrationState('blocked')).toBe(true)
    expect(isOrchestrationState('done')).toBe(false)
  })
})

describe('work name / integration branch', () => {
  it('builds orch/<name>', () => {
    expect(integrationBranchName('parent-child-1')).toBe('orch/parent-child-1')
  })
  it.each(['', 'A', 'a/b', '../x', '-a', 'a b', 'あ'])('rejects %j', (name) => {
    expect(isValidWorkName(name)).toBe(false)
    expect(() => integrationBranchName(name)).toThrow(/Invalid work name/)
  })
  it('accepts the max length and rejects one over', () => {
    expect(isValidWorkName('a'.repeat(MAX_WORK_NAME_LENGTH))).toBe(true)
    expect(isValidWorkName('a'.repeat(MAX_WORK_NAME_LENGTH + 1))).toBe(false)
  })
})

describe('preset slots', () => {
  it('recommends Sonnet for coordinator/worker and Opus for investigator/final_review', () => {
    expect(RECOMMENDED_MODEL_FAMILIES).toEqual({ coordinator: 'sonnet', worker: 'sonnet', investigator: 'opus', final_review: 'opus' })
  })
  it('has a recommendation for every slot', () => {
    expect(Object.keys(RECOMMENDED_MODEL_FAMILIES).sort()).toEqual([...ORCHESTRATION_PRESET_SLOTS].sort())
    expect(isOrchestrationPresetSlot('final_review')).toBe(true)
    expect(isOrchestrationPresetSlot('worker2')).toBe(false)
  })
})

describe('orchestration API paths', () => {
  it('builds the parent/child paths', () => {
    expect(API_PATHS.taskChildren('p')).toBe('/api/tasks/p/children')
    expect(API_PATHS.taskChildFeedback('p', 'c')).toBe('/api/tasks/p/children/c/feedback')
    expect(API_PATHS.taskOrchestrationMerge('p')).toBe('/api/tasks/p/orchestration/merge')
    expect(API_PATHS.orchestrationSettings).toBe('/api/orchestration/settings')
  })
  it('builds the plan path', () => {
    expect(API_PATHS.taskPlan('p')).toBe('/api/tasks/p/plan')
  })
})

describe('model names', () => {
  it.each(['sonnet', 'opus', 'claude-opus-5-5', 'a.b_c:d-1', 'a'.repeat(64)])('accepts %s', (value) => {
    expect(isValidModelName(value)).toBe(true)
  })
  it.each(['', 'a'.repeat(65), 'a b', 'x;y', '$(id)', '--model', 'a\nb', '日本語', 1, null, undefined])('rejects %j', (value) => {
    expect(isValidModelName(value)).toBe(false)
  })
})

describe('supportsModelOverride', () => {
  it.each(['claude', '/opt/bin/claude'])('is true for %s', (command) => expect(supportsModelOverride(command)).toBe(true))
  it.each(['codex', 'gemini', 'claude-wrapper', ''])('is false for %s', (command) => expect(supportsModelOverride(command)).toBe(false))
})

describe('applyModelToArgs', () => {
  it('appends --model when absent', () => expect(applyModelToArgs(['-p'], 'opus')).toEqual(['-p', '--model', 'opus']))
  it('replaces --model <value>', () => expect(applyModelToArgs(['--model', 'a', '-p'], 'opus')).toEqual(['-p', '--model', 'opus']))
  it('replaces --model=<value>', () => expect(applyModelToArgs(['--model=a', '-p'], 'opus')).toEqual(['-p', '--model', 'opus']))
  it('does not mutate the input', () => {
    const args = ['--model', 'a']
    applyModelToArgs(args, 'opus')
    expect(args).toEqual(['--model', 'a'])
  })
  it('inserts --model before a -- separator so it stays an option', () => {
    expect(applyModelToArgs(['-p', '--', 'prompt'], 'opus')).toEqual(['-p', '--model', 'opus', '--', 'prompt'])
  })
  it('replaces an existing --model and still places it before --', () => {
    expect(applyModelToArgs(['--model', 'a', '--', 'x'], 'opus')).toEqual(['--model', 'opus', '--', 'x'])
  })
})

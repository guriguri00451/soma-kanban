import { describe, expect, it } from 'vitest'
import {
  MAX_TASK_DESCRIPTION_LENGTH,
  MAX_TASK_TITLE_LENGTH,
  isAiProjectContext,
  isAiRole,
  isTaskChatMessage,
  isTaskDraft,
} from './ai.js'
import { API_PATHS } from './api.js'

const nonObjects: unknown[] = [null, undefined, 'x', [], 0, true]

describe('isTaskChatMessage', () => {
  it.each(['user', 'assistant'])('returns true for role %s', (role) => {
    expect(isTaskChatMessage({ role, content: 'hi' })).toBe(true)
  })
  it('returns true for empty content', () => {
    expect(isTaskChatMessage({ role: 'user', content: '' })).toBe(true)
  })
  it('returns false for an unknown role', () => {
    expect(isTaskChatMessage({ role: 'system', content: 'hi' })).toBe(false)
  })
  it('returns false when content is not a string', () => {
    expect(isTaskChatMessage({ role: 'user', content: 1 })).toBe(false)
  })
  it.each(nonObjects)('returns false for %j', (value) => {
    expect(isTaskChatMessage(value)).toBe(false)
  })
})

describe('isTaskDraft', () => {
  it('returns true for a valid draft', () => {
    expect(isTaskDraft({ title: 'a', description: '' })).toBe(true)
  })
  it('returns true at the max lengths', () => {
    expect(
      isTaskDraft({
        title: 'a'.repeat(MAX_TASK_TITLE_LENGTH),
        description: 'b'.repeat(MAX_TASK_DESCRIPTION_LENGTH),
      }),
    ).toBe(true)
  })
  it('returns false for an empty title', () => {
    expect(isTaskDraft({ title: '', description: '' })).toBe(false)
  })
  it('returns false when title exceeds the limit', () => {
    expect(isTaskDraft({ title: 'a'.repeat(MAX_TASK_TITLE_LENGTH + 1), description: '' })).toBe(false)
  })
  it('returns false when description exceeds the limit', () => {
    expect(isTaskDraft({ title: 'a', description: 'b'.repeat(MAX_TASK_DESCRIPTION_LENGTH + 1) })).toBe(false)
  })
  it('returns false when description is missing', () => {
    expect(isTaskDraft({ title: 'a' })).toBe(false)
  })
  it.each(nonObjects)('returns false for %j', (value) => {
    expect(isTaskDraft(value)).toBe(false)
  })
})

describe('isAiRole', () => {
  it('returns true for a valid role', () => {
    expect(isAiRole({ id: 'engineer', name: 'エンジニア', content: '' })).toBe(true)
  })
  it('returns false when name is missing', () => {
    expect(isAiRole({ id: 'engineer', content: '' })).toBe(false)
  })
  it.each(nonObjects)('returns false for %j', (value) => {
    expect(isAiRole(value)).toBe(false)
  })
})

describe('isAiProjectContext', () => {
  it('returns true for a missing context with no optional fields', () => {
    expect(isAiProjectContext({ overview: '', edited: false, status: 'missing' })).toBe(true)
  })
  it('returns true for a ready context with all fields', () => {
    expect(
      isAiProjectContext({
        overview: 'x',
        generatedAt: '2026-01-01T00:00:00Z',
        headSha: 'abc',
        edited: true,
        status: 'ready',
      }),
    ).toBe(true)
  })
  it('returns false for an unknown status', () => {
    expect(isAiProjectContext({ overview: '', edited: false, status: 'done' })).toBe(false)
  })
  it('returns false when edited is not a boolean', () => {
    expect(isAiProjectContext({ overview: '', edited: 'no', status: 'ready' })).toBe(false)
  })
  it('returns false when headSha is not a string', () => {
    expect(isAiProjectContext({ overview: '', edited: false, status: 'ready', headSha: 1 })).toBe(false)
  })
  it.each(nonObjects)('returns false for %j', (value) => {
    expect(isAiProjectContext(value)).toBe(false)
  })
})

describe('AI API paths', () => {
  it('builds project-scoped paths', () => {
    expect(API_PATHS.projectTaskChat('p1')).toBe('/api/projects/p1/task-chat')
    expect(API_PATHS.projectAiContext('p1')).toBe('/api/projects/p1/ai-context')
    expect(API_PATHS.projectAiContextRefresh('p1')).toBe('/api/projects/p1/ai-context/refresh')
  })
  it('exposes the roles path', () => {
    expect(API_PATHS.aiRoles).toBe('/api/ai/roles')
  })
})

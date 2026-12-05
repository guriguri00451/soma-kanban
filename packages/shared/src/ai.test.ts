import { describe, expect, it } from 'vitest'
import {
  MAX_DRAFT_CHILDREN,
  MAX_TASK_DESCRIPTION_LENGTH,
  MAX_TASK_TITLE_LENGTH,
  isAiProjectContext,
  isAiRole,
  isGetProjectChatResponse,
  isPostProjectChatRequest,
  isPostProjectChatResponse,
  isProjectChatEntry,
  isTokenUsage,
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

const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0 }
const userEntry = { id: 'e1', role: 'user', content: 'hi', createdAt: '2026-01-01T00:00:00Z' }
const assistantEntry = { ...userEntry, id: 'e2', role: 'assistant', drafts: [{ title: 't', description: '' }], usage }

describe('isTokenUsage', () => {
  it('returns true for non-negative integers', () => {
    expect(isTokenUsage(usage)).toBe(true)
  })
  it.each([-1, 1.5, NaN, '1', undefined])('returns false for inputTokens=%j', (inputTokens) => {
    expect(isTokenUsage({ ...usage, inputTokens })).toBe(false)
  })
  it.each(['outputTokens', 'cacheReadTokens', 'cacheCreationTokens'])('returns false when %s is missing', (key) => {
    expect(isTokenUsage({ ...usage, [key]: undefined })).toBe(false)
  })
  it.each(nonObjects)('returns false for %j', (value) => {
    expect(isTokenUsage(value)).toBe(false)
  })
})

describe('isProjectChatEntry', () => {
  it.each([userEntry, assistantEntry])('returns true for %j', (entry) => {
    expect(isProjectChatEntry(entry)).toBe(true)
  })
  it.each([
    { id: '' },
    { role: 'system' },
    { content: 1 },
    { createdAt: undefined },
    { drafts: [{ title: '', description: '' }] },
    { drafts: 'x' },
    { usage: {} },
  ])('returns false when overridden with %j', (override) => {
    expect(isProjectChatEntry({ ...userEntry, ...override })).toBe(false)
  })
  it.each(nonObjects)('returns false for %j', (value) => {
    expect(isProjectChatEntry(value)).toBe(false)
  })
})

describe('isGetProjectChatResponse', () => {
  it('returns true for an empty history', () => {
    expect(isGetProjectChatResponse({ entries: [], totalTokens: 0 })).toBe(true)
  })
  it('returns false for an invalid entry', () => {
    expect(isGetProjectChatResponse({ entries: [{}], totalTokens: 0 })).toBe(false)
  })
  it('returns false when totalTokens is missing', () => {
    expect(isGetProjectChatResponse({ entries: [] })).toBe(false)
  })
})

describe('isPostProjectChatRequest', () => {
  it('returns true for a preset and a message', () => {
    expect(isPostProjectChatRequest({ presetId: 'p', content: 'hi' })).toBe(true)
  })
  it.each([
    { presetId: '', content: 'hi' },
    { presetId: 'p', content: '' },
    { presetId: 'p', content: '  \n' },
    { presetId: 'p' },
  ])('returns false for %j', (request) => {
    expect(isPostProjectChatRequest(request)).toBe(false)
  })
})

describe('isPostProjectChatResponse', () => {
  it('returns true for a user and assistant pair', () => {
    expect(isPostProjectChatResponse({ entries: [userEntry, assistantEntry], totalTokens: 15 })).toBe(true)
  })
  it.each([[[userEntry]], [[assistantEntry, userEntry]], [[userEntry, assistantEntry, userEntry]]])(
    'returns false for entries=%j',
    (entries) => {
      expect(isPostProjectChatResponse({ entries, totalTokens: 0 })).toBe(false)
    },
  )
})

describe('AI API paths', () => {
  it('builds the chat history path', () => {
    expect(API_PATHS.projectChat('p1')).toBe('/api/projects/p1/chat')
  })
  it('builds project-scoped paths', () => {
    expect(API_PATHS.projectTaskChat('p1')).toBe('/api/projects/p1/task-chat')
    expect(API_PATHS.projectAiContext('p1')).toBe('/api/projects/p1/ai-context')
    expect(API_PATHS.projectAiContextRefresh('p1')).toBe('/api/projects/p1/ai-context/refresh')
  })
  it('exposes the roles path', () => {
    expect(API_PATHS.aiRoles).toBe('/api/ai/roles')
  })
})

describe('isTaskDraft with children', () => {
  const child = { title: 'c', description: '', role: 'worker' }

  it('returns true for a parent with independent children', () => {
    expect(isTaskDraft({ title: 'p', description: '', children: [child, { ...child, role: 'investigator' }] })).toBe(true)
  })
  it('returns false for an empty children array', () => {
    expect(isTaskDraft({ title: 'p', description: '', children: [] })).toBe(false)
  })
  it('returns true at MAX_DRAFT_CHILDREN and false above it', () => {
    const make = (n: number) => ({ title: 'p', description: '', children: Array.from({ length: n }, () => child) })
    expect(isTaskDraft(make(MAX_DRAFT_CHILDREN))).toBe(true)
    expect(isTaskDraft(make(MAX_DRAFT_CHILDREN + 1))).toBe(false)
  })
  it('returns false for a child with coordinator or unknown role', () => {
    expect(isTaskDraft({ title: 'p', description: '', children: [{ ...child, role: 'coordinator' }] })).toBe(false)
    expect(isTaskDraft({ title: 'p', description: '', children: [{ ...child, role: undefined }] })).toBe(false)
  })
  it('returns false for a nested child', () => {
    expect(isTaskDraft({ title: 'p', description: '', children: [{ ...child, children: [child] }] })).toBe(false)
  })
  it('returns false for an over-long child title', () => {
    expect(isTaskDraft({ title: 'p', description: '', children: [{ ...child, title: 'a'.repeat(MAX_TASK_TITLE_LENGTH + 1) }] })).toBe(false)
  })
  it('returns false when children is not an array', () => {
    expect(isTaskDraft({ title: 'p', description: '', children: 'x' })).toBe(false)
  })
})

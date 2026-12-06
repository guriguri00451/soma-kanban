import { describe, expect, it } from 'vitest'
import { API_ERROR_CODES, API_PATHS } from './api.js'
import { FINISH_HEAD_MISMATCH_MESSAGE, FINISH_HEAD_MISMATCH_STATUS } from './constants.js'
import { isFinishMode } from './models.js'
import { isFinishPreview, isFinishRequest, isFinishResponse } from './finish.js'

const preview = {
  mode: 'pr',
  branch: 'feature/x',
  baseBranch: 'main',
  commitCount: 3,
  diffStat: ' a.ts | 2 +-',
  headSha: 'abc123',
  canCreatePr: true,
}
const nonObjects: unknown[] = [null, undefined, 'x', [], 0, true]

describe('isFinishPreview', () => {
  it('returns true for a valid preview', () => {
    expect(isFinishPreview(preview)).toBe(true)
  })
  it('returns true with blockedReason when PR cannot be created', () => {
    expect(isFinishPreview({ ...preview, canCreatePr: false, blockedReason: 'gh not logged in' })).toBe(true)
  })
  it('returns true for merge mode', () => {
    expect(isFinishPreview({ ...preview, mode: 'merge' })).toBe(true)
  })
  it('returns false for an unknown mode', () => {
    expect(isFinishPreview({ ...preview, mode: 'rebase' })).toBe(false)
  })
  it('returns true for zero commits and an empty diffStat', () => {
    expect(isFinishPreview({ ...preview, commitCount: 0, diffStat: '' })).toBe(true)
  })
  it.each(['mode', 'branch', 'baseBranch', 'commitCount', 'diffStat', 'headSha', 'canCreatePr'])(
    'returns false when %s is missing',
    (key) => {
      const { [key]: _removed, ...rest } = preview as Record<string, unknown>
      expect(isFinishPreview(rest)).toBe(false)
    },
  )
  it.each(['branch', 'baseBranch', 'headSha'])('returns false when %s is an empty string', (key) => {
    expect(isFinishPreview({ ...preview, [key]: '' })).toBe(false)
  })
  it.each([-1, 1.5, NaN, Infinity, '3'])('returns false for commitCount=%j', (commitCount) => {
    expect(isFinishPreview({ ...preview, commitCount })).toBe(false)
  })
  it('returns false when canCreatePr is not a boolean', () => {
    expect(isFinishPreview({ ...preview, canCreatePr: 'true' })).toBe(false)
  })
  it('returns false when diffStat is not a string', () => {
    expect(isFinishPreview({ ...preview, diffStat: 1 })).toBe(false)
  })
  it('returns false for an empty or non-string blockedReason', () => {
    expect(isFinishPreview({ ...preview, blockedReason: '' })).toBe(false)
    expect(isFinishPreview({ ...preview, blockedReason: 1 })).toBe(false)
  })
  it.each(nonObjects)('returns false without throwing for %j', (value) => {
    expect(isFinishPreview(value)).toBe(false)
  })
})

describe('isFinishRequest', () => {
  it('returns true for a valid request', () => {
    expect(isFinishRequest({ expectedHead: 'abc123' })).toBe(true)
  })
  it('returns false for an empty expectedHead', () => {
    expect(isFinishRequest({ expectedHead: '' })).toBe(false)
  })
  it('returns false when expectedHead is missing or not a string', () => {
    expect(isFinishRequest({})).toBe(false)
    expect(isFinishRequest({ expectedHead: 1 })).toBe(false)
  })
  it.each(nonObjects)('returns false without throwing for %j', (value) => {
    expect(isFinishRequest(value)).toBe(false)
  })
})

describe('isFinishResponse', () => {
  const pr = { mode: 'pr', prUrl: 'https://github.com/o/r/pull/1' }
  const merge = { mode: 'merge', mergedSha: 'abc123', baseBranch: 'main', isLocalBaseUpdated: true }

  it.each([pr, merge, { ...merge, isLocalBaseUpdated: false }])('returns true for %j', (response) => {
    expect(isFinishResponse(response)).toBe(true)
  })
  it.each([
    { prUrl: pr.prUrl },
    { mode: 'pr', prUrl: '' },
    { mode: 'pr', prUrl: null },
    { ...merge, mergedSha: '' },
    { ...merge, baseBranch: undefined },
    { ...merge, isLocalBaseUpdated: undefined },
    { ...merge, isLocalBaseUpdated: 'false' },
    { ...merge, mode: 'pr' },
    { ...pr, mode: 'rebase' },
  ])('returns false for %j', (response) => {
    expect(isFinishResponse(response)).toBe(false)
  })
  it.each(nonObjects)('returns false without throwing for %j', (value) => {
    expect(isFinishResponse(value)).toBe(false)
  })
})

describe('isFinishMode', () => {
  it.each(['pr', 'merge'])('returns true for %s', (mode) => {
    expect(isFinishMode(mode)).toBe(true)
  })
  it.each(['rebase', '', ...nonObjects])('returns false for %j', (value) => {
    expect(isFinishMode(value)).toBe(false)
  })
})

describe('finish contract constants', () => {
  it('builds the finish paths', () => {
    expect(API_PATHS.taskFinishPreview('t1')).toBe('/api/tasks/t1/finish-preview')
    expect(API_PATHS.taskFinish('t1')).toBe('/api/tasks/t1/finish')
  })
  it('reports a HEAD mismatch as 409 with the existing conflict code', () => {
    expect(API_ERROR_CODES).toContain('conflict')
    expect(FINISH_HEAD_MISMATCH_MESSAGE).toBe('head_mismatch')
    expect(FINISH_HEAD_MISMATCH_STATUS).toBe(409)
  })
})

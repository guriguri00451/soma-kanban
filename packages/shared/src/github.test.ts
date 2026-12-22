import { describe, expect, it } from 'vitest'
import { isValidBranchName, isValidGithubLabel, parseGithubIssueUrl } from './github.js'

describe('parseGithubIssueUrl', () => {
  it('parses a plain issue URL', () => {
    expect(parseGithubIssueUrl('https://github.com/octo/repo/issues/12')).toEqual({ owner: 'octo', repo: 'repo', number: 12 })
  })
  it('accepts surrounding whitespace, a trailing slash and a fragment', () => {
    expect(parseGithubIssueUrl('  https://github.com/octo/re.po-x/issues/3/#issuecomment-1 \n')?.number).toBe(3)
  })
  it.each([
    'http://github.com/octo/repo/issues/12',
    'https://example.com/octo/repo/issues/12',
    'https://github.com.evil.test/octo/repo/issues/12',
    'https://github.com/octo/repo/pull/12',
    'https://github.com/octo/repo/issues/abc',
    'see https://github.com/octo/repo/issues/12',
    'https://github.com/octo/../issues/12',
    '',
  ])('rejects %j', (text) => {
    expect(parseGithubIssueUrl(text)).toBeUndefined()
  })
})

describe('isValidBranchName', () => {
  it.each(['main', 'release/1.0', 'task/foo-1234abcd'])('accepts %s', (name) => expect(isValidBranchName(name)).toBe(true))
  it.each(['', '-x', 'a..b', 'a b', 'a~1', 'a/', 'x.lock', 'a@{1}', 'a:b'])('rejects %j', (name) => expect(isValidBranchName(name)).toBe(false))
})

describe('isValidGithubLabel', () => {
  it('rejects commas and blank edges', () => {
    expect(isValidGithubLabel('bug')).toBe(true)
    expect(isValidGithubLabel('a,b')).toBe(false)
    expect(isValidGithubLabel(' a')).toBe(false)
    expect(isValidGithubLabel('')).toBe(false)
  })
})

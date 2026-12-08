import { describe, expect, it } from 'vitest'
import { MAX_SHARED_FILE_PATH_LENGTH, MAX_SHARED_FILES, validateSharedFiles } from './shared-files.js'

describe('validateSharedFiles', () => {
  it('accepts an empty list', () => {
    expect(validateSharedFiles([])).toEqual({ ok: true, value: [] })
  })

  it('accepts nested relative paths and strips a leading ./', () => {
    expect(validateSharedFiles(['.env', './apps/web/.env.local'])).toEqual({ ok: true, value: ['.env', 'apps/web/.env.local'] })
  })

  it('accepts exactly the maximum count and path length', () => {
    const many = Array.from({ length: MAX_SHARED_FILES }, (_, i) => `f${i}`)
    expect(validateSharedFiles(many).ok).toBe(true)
    expect(validateSharedFiles(['a'.repeat(MAX_SHARED_FILE_PATH_LENGTH)]).ok).toBe(true)
  })

  it.each([
    ['not an array', '.env'],
    ['non-string entry', [1]],
    ['empty string', ['']],
    ['whitespace only', ['  ']],
    ['absolute path', ['/etc/passwd']],
    ['windows drive path', ['C:/x']],
    ['home path', ['~/.env']],
    ['parent segment', ['../outside/.env']],
    ['parent segment in the middle', ['a/../../b']],
    ['dot segment', ['a/./b']],
    ['empty segment', ['a//b']],
    ['trailing slash', ['a/']],
    ['backslash', ['a\\b']],
    ['.git directory', ['.git/config']],
    ['nested .git', ['sub/.git/hooks/pre-commit']],
    ['.git itself (any case)', ['.GIT']],
    ['control character', ['a\nb']],
    ['duplicate', ['.env', '.env']],
    ['duplicate after ./ normalization', ['.env', './.env']],
    ['too long path', ['a'.repeat(MAX_SHARED_FILE_PATH_LENGTH + 1)]],
    ['too many entries', Array.from({ length: MAX_SHARED_FILES + 1 }, (_, i) => `f${i}`)],
  ])('rejects %s', (_label, value) => {
    expect(validateSharedFiles(value).ok).toBe(false)
  })
})

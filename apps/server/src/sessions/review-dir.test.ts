import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UnsafePathError } from '../review/safe-dir.js'
import { ensureReviewDirSync } from './review-dir.js'

let root: string

beforeEach(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'soma-review-dir-'))) })
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('ensureReviewDirSync', () => {
  it('creates .soma/review with mode 0700', () => {
    const cwd = path.join(root, 'work')
    fs.mkdirSync(cwd)
    const dir = ensureReviewDirSync(cwd)
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700)
  })

  it('removes the empty review dir and throws when .soma is swapped for an outside symlink during creation', () => {
    const cwd = path.join(root, 'work')
    const outside = path.join(root, 'outside')
    fs.mkdirSync(path.join(cwd, '.soma'), { recursive: true })
    fs.mkdirSync(outside)
    const realMkdir = fs.mkdirSync
    vi.spyOn(fs, 'mkdirSync').mockImplementation(((target: fs.PathLike, options?: fs.MakeDirectoryOptions) => {
      if (String(target) === path.join(cwd, '.soma', 'review')) {
        fs.renameSync(path.join(cwd, '.soma'), path.join(cwd, '.soma-real'))
        fs.symlinkSync(outside, path.join(cwd, '.soma'))
      }
      return realMkdir(target, options)
    }) as typeof fs.mkdirSync)

    expect(() => ensureReviewDirSync(cwd)).toThrow(UnsafePathError)
    expect(fs.existsSync(path.join(outside, 'review'))).toBe(false)
  })
})

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { discardCreatedFile, openWithin, OutsideRootError } from './safe-open.js'

let root: string
let workdir: string
let outside: string

beforeEach(async () => {
  root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'soma-safe-open-')))
  workdir = path.join(root, 'work')
  outside = path.join(root, 'outside')
  await fsp.mkdir(path.join(workdir, '.soma', 'review'), { recursive: true })
  await fsp.mkdir(path.join(outside, 'review'), { recursive: true })
  await fsp.writeFile(path.join(outside, 'review', 'shot.png'), 'OUTSIDE')
})

afterEach(async () => {
  await fsp.rm(root, { recursive: true, force: true })
})

/** 呼び出し側が確認した「あと」に、途中のディレクトリが外への symlink に入れ替わった状態を作る */
async function swapSomaForSymlink(): Promise<void> {
  await fsp.rename(path.join(workdir, '.soma'), path.join(workdir, '.soma-real'))
  await fsp.symlink(outside, path.join(workdir, '.soma'))
}

const isRejection = (error: unknown) =>
  error instanceof OutsideRootError || (error as NodeJS.ErrnoException).code === 'ELOOP'

describe('openWithin', () => {
  it('opens a regular file for reading', async () => {
    const file = path.join(workdir, '.soma', 'review', 'a.png')
    await fsp.writeFile(file, 'inside')
    const handle = await openWithin(file, fs.constants.O_RDONLY, workdir)
    expect((await handle.readFile()).toString()).toBe('inside')
    await handle.close()
  })

  it('refuses to read through an intermediate symlink pointing outside', async () => {
    await swapSomaForSymlink()
    const error = await openWithin(path.join(workdir, '.soma', 'review', 'shot.png'), fs.constants.O_RDONLY, workdir).catch((e: unknown) => e)
    expect(isRejection(error)).toBe(true)
  })

  it('creates nothing outside when the intermediate directory is a symlink', async () => {
    await swapSomaForSymlink()
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL
    const error = await openWithin(path.join(workdir, '.soma', 'review', 'new.png'), flags, workdir, 0o600).catch((e: unknown) => e)
    expect(isRejection(error)).toBe(true)
    expect(await fsp.readdir(path.join(outside, 'review'))).toEqual(['shot.png'])
  })
})

describe('openWithin where the fd path cannot be verified', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
  })

  async function loadOn(platform: string) {
    vi.resetModules()
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform as NodeJS.Platform)
    return import('./safe-open.js')
  }

  const createFlags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL

  it('fails with OutsideRootError and removes the created file on an unsupported platform', async () => {
    const mod = await loadOn('freebsd')
    const file = path.join(workdir, '.soma', 'review', 'new.png')
    const error = await mod.openWithin(file, createFlags, workdir, 0o600).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(mod.OutsideRootError)
    expect(fs.existsSync(file)).toBe(false)
  })

  it('fails with the fixed OutsideRootError message, not a raw error, when /proc cannot be read on linux', async () => {
    const mod = await loadOn('linux')
    vi.spyOn(fsp, 'readlink').mockRejectedValue(Object.assign(new Error(`ENOENT: no such file, readlink '/proc/self/fd/9'`), { code: 'ENOENT' }))
    const file = path.join(workdir, '.soma', 'review', 'new.png')
    const error = await mod.openWithin(file, createFlags, workdir, 0o600).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(mod.OutsideRootError)
    expect((error as Error).message).toBe('opened file is outside the allowed directory')
    expect(fs.existsSync(file)).toBe(false)
  })
})

describe('discardCreatedFile (fallback when /proc is unavailable)', () => {
  it('removes a file created outside when the parent directory was swapped for a symlink after open', async () => {
    const file = path.join(workdir, '.soma', 'review', 'new.png')
    const handle = await fsp.open(file, 'wx')
    await handle.write('data')
    // open の後で親が外への symlink に入れ替わり、パス上の dev/ino は別ファイル（ここでは無い）になる
    await fsp.rename(file, path.join(outside, 'review', 'new.png'))
    await fsp.rename(path.join(workdir, '.soma', 'review'), path.join(workdir, 'review-real'))
    await fsp.symlink(path.join(outside, 'review'), path.join(workdir, '.soma', 'review'))

    await discardCreatedFile(handle, file)
    await handle.close()

    await expect(fsp.stat(path.join(outside, 'review', 'new.png'))).rejects.toThrow()
  })

  it('leaves an unrelated file at the path alone (dev/ino mismatch) but empties the created one', async () => {
    const file = path.join(workdir, '.soma', 'review', 'new.png')
    const handle = await fsp.open(file, 'wx')
    await handle.write('data')
    await fsp.rename(file, path.join(workdir, 'moved.png'))
    await fsp.writeFile(file, 'someone else')

    await discardCreatedFile(handle, file)
    await handle.close()

    expect(await fsp.readFile(file, 'utf8')).toBe('someone else')
    expect((await fsp.stat(path.join(workdir, 'moved.png'))).size).toBe(0)
  })
})

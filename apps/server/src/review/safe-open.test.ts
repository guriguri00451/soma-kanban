import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openWithin, OutsideRootError } from './safe-open.js'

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

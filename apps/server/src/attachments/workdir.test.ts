import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { copyAttachmentsToWorkdir, removeAttachmentCopies, workdirFileName, WorkdirCopyError } from './workdir.js'

const ID = '11111111-1111-4111-8111-111111111111'
const OTHER_ID = '22222222-2222-4222-8222-222222222222'
let root: string
let workdir: string
let sourceDir: string

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'soma-att-')))
  workdir = path.join(root, 'work')
  sourceDir = path.join(root, 'src')
  fs.mkdirSync(workdir)
  fs.mkdirSync(sourceDir)
})
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

const sourcePathOf = (a: { id: string }) => path.join(sourceDir, a.id)
const write = (id: string, content: string) => fs.writeFileSync(path.join(sourceDir, id), content)

describe('copyAttachmentsToWorkdir', () => {
  it('copies into .soma/attachments with a server-generated name', async () => {
    write(ID, 'png-bytes')
    const [copied] = await copyAttachmentsToWorkdir(workdir, [{ id: ID, mime: 'image/png' }], sourcePathOf)
    expect(copied).toBe(path.join(workdir, '.soma', 'attachments', `${ID}.png`))
    expect(fs.readFileSync(copied!, 'utf8')).toBe('png-bytes')
  })

  it('uses .jpg for jpeg', () => {
    expect(workdirFileName({ id: ID, mime: 'image/jpeg' })).toBe(`${ID}.jpg`)
  })

  it('reuses an identical copy that already exists', async () => {
    write(ID, 'same')
    await copyAttachmentsToWorkdir(workdir, [{ id: ID, mime: 'image/png' }], sourcePathOf)
    await expect(copyAttachmentsToWorkdir(workdir, [{ id: ID, mime: 'image/png' }], sourcePathOf)).resolves.toHaveLength(1)
  })

  it('fails when the source file is missing', async () => {
    await expect(copyAttachmentsToWorkdir(workdir, [{ id: ID, mime: 'image/png' }], sourcePathOf)).rejects.toBeInstanceOf(WorkdirCopyError)
  })

  it('fails as a whole when one of several sources is missing', async () => {
    write(ID, 'a')
    await expect(copyAttachmentsToWorkdir(workdir, [{ id: ID, mime: 'image/png' }, { id: OTHER_ID, mime: 'image/png' }], sourcePathOf))
      .rejects.toBeInstanceOf(WorkdirCopyError)
  })

  it('refuses when .soma is a symlink pointing outside the workdir', async () => {
    const outside = path.join(root, 'outside')
    fs.mkdirSync(outside)
    fs.symlinkSync(outside, path.join(workdir, '.soma'))
    write(ID, 'a')
    await expect(copyAttachmentsToWorkdir(workdir, [{ id: ID, mime: 'image/png' }], sourcePathOf)).rejects.toBeInstanceOf(WorkdirCopyError)
    expect(fs.readdirSync(outside)).toEqual([])
  })

  it('refuses to write through a symlink planted at the destination', async () => {
    const outside = path.join(root, 'victim')
    fs.writeFileSync(outside, 'keep')
    const dir = path.join(workdir, '.soma', 'attachments')
    fs.mkdirSync(dir, { recursive: true })
    fs.symlinkSync(outside, path.join(dir, `${ID}.png`))
    write(ID, 'overwrite')
    await expect(copyAttachmentsToWorkdir(workdir, [{ id: ID, mime: 'image/png' }], sourcePathOf)).rejects.toBeInstanceOf(WorkdirCopyError)
    expect(fs.readFileSync(outside, 'utf8')).toBe('keep')
  })
})

describe('removeAttachmentCopies', () => {
  it('removes only the given copies', async () => {
    write(ID, 'a')
    write(OTHER_ID, 'b')
    await copyAttachmentsToWorkdir(workdir, [{ id: ID, mime: 'image/png' }, { id: OTHER_ID, mime: 'image/png' }], sourcePathOf)
    await removeAttachmentCopies(workdir, [{ id: ID, mime: 'image/png' }])
    expect(fs.readdirSync(path.join(workdir, '.soma', 'attachments'))).toEqual([`${OTHER_ID}.png`])
  })

  it('does nothing when the workdir is gone or undefined', async () => {
    await expect(removeAttachmentCopies(path.join(root, 'gone'), [{ id: ID, mime: 'image/png' }])).resolves.toBeUndefined()
    await expect(removeAttachmentCopies(undefined, [{ id: ID, mime: 'image/png' }])).resolves.toBeUndefined()
  })
})

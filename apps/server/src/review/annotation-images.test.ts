import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openStore, type Store } from '../store/index.js'
import { AnnotationImageRejectedError, AnnotationImageStore } from './annotation-images.js'

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest')])
const HOUR_MS = 60 * 60 * 1000

let root: string
let store: Store
let images: AnnotationImageStore
const uploadDir = () => path.join(root, 'annotation-uploads')

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'soma-annotation-images-'))
  store = openStore({ home: root })
  images = new AnnotationImageStore(store)
})

afterEach(async () => {
  store.close()
  await fs.rm(root, { recursive: true, force: true })
})

describe('AnnotationImageStore', () => {
  it('saves a png under a server-issued uuid name', async () => {
    const imageId = await images.save(PNG)

    expect(imageId).toMatch(/^[0-9a-f-]{36}$/)
    expect((await fs.readFile(images.pathOf(imageId)!)).equals(PNG)).toBe(true)
  })

  it.each(['../x', 'not-a-uuid', '', '00000000-0000-4000-8000-00000000000'])('returns no path for the malformed id %j', (imageId) => {
    expect(images.pathOf(imageId)).toBeUndefined()
  })

  it('rejects a non-png body and leaves no file', async () => {
    await expect(images.save(Buffer.from('GIF89a-not-a-png'))).rejects.toMatchObject({ reason: 'not-png' })
    expect(await fs.readdir(uploadDir())).toEqual([])
  })

  it('rejects an empty body', async () => {
    await expect(images.save(Buffer.alloc(0))).rejects.toBeInstanceOf(AnnotationImageRejectedError)
  })

  it('sweeps images older than an hour on the next upload and keeps fresh ones', async () => {
    const stale = await images.save(PNG)
    const fresh = await images.save(PNG)
    const old = new Date(Date.now() - 2 * HOUR_MS)
    await fs.utimes(images.pathOf(stale)!, old, old)

    await images.save(PNG)

    await expect(fs.stat(images.pathOf(stale)!)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.stat(images.pathOf(fresh)!)).resolves.toBeDefined()
  })

  it('removes an uploaded image and ignores a missing one', async () => {
    const imageId = await images.save(PNG)
    await images.remove(imageId)
    await images.remove(imageId)

    await expect(fs.stat(images.pathOf(imageId)!)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

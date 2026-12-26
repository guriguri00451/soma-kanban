import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_ATTACHMENTS_PER_TASK } from '@soma-kanban/shared'
import { openStore, type Store } from '../store/index.js'
import { AttachmentLimitError } from '../store/repos.js'
import { AttachmentRejectedError, AttachmentStorage } from './storage.js'

let home: string
let store: Store
let storage: AttachmentStorage
let taskId: string

const png = (extra = 8) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(extra)])
const jpeg = () => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])
const exists = (p: string) => fs.access(p).then(() => true, () => false)

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'soma-attach-'))
  store = openStore({ home })
  storage = new AttachmentStorage(store)
  const project = store.projects.create({ name: 'p', path: '/tmp/p', source: 'manual' })
  taskId = store.tasks.create({ projectId: project.id, title: 't' }).id
})

afterEach(async () => {
  store.close()
  await fs.rm(home, { recursive: true, force: true })
})

describe('AttachmentStorage', () => {
  it('saves a png under the per-task directory and records it', async () => {
    const attachment = await storage.save({ taskId, fileName: 'shot.png', content: png() })
    expect(attachment).toMatchObject({ taskId, fileName: 'shot.png', mime: 'image/png', sizeBytes: 16 })
    expect(storage.filePath(attachment)).toBe(path.join(home, 'attachments', taskId, `${attachment.id}.png`))
    expect(await exists(storage.filePath(attachment))).toBe(true)
  })

  it('detects jpeg by content even when the file name says png', async () => {
    const attachment = await storage.save({ taskId, fileName: 'x.png', content: jpeg() })
    expect(attachment.mime).toBe('image/jpeg')
  })

  it('rejects content that is not png or jpeg regardless of the file name', async () => {
    await expect(storage.save({ taskId, fileName: 'x.png', content: Buffer.from('GIF89a....') }))
      .rejects.toMatchObject({ reason: 'unsupported-type' })
  })

  it('rejects an empty file', async () => {
    await expect(storage.save({ taskId, fileName: 'x.png', content: Buffer.alloc(0) })).rejects.toBeInstanceOf(AttachmentRejectedError)
  })

  it('saves an image over 10MB from a stream and records its size', async () => {
    const sizeBytes = 11 * 1024 * 1024
    const content = png(sizeBytes - 8)
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(content.subarray(0, 5)) // 先頭の判定が複数チャンクにまたがっても通る
        controller.enqueue(content.subarray(5))
        controller.close()
      },
    })
    const saved = await storage.save({ taskId, fileName: 'big.png', content: stream })
    expect(saved.sizeBytes).toBe(sizeBytes)
    expect((await fs.stat(storage.filePath(saved))).size).toBe(sizeBytes)
  })

  it('removes the temporary file when a streamed body is not an image', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.from('GIF89a'.repeat(100)))
        controller.close()
      },
    })
    await expect(storage.save({ taskId, fileName: 'x.png', content: stream })).rejects.toMatchObject({ reason: 'unsupported-type' })
    expect(await fs.readdir(path.join(home, 'attachments', taskId))).toEqual([])
  })

  it('rejects the sixth attachment and leaves no orphan file', async () => {
    for (let i = 0; i < MAX_ATTACHMENTS_PER_TASK; i++) await storage.save({ taskId, fileName: `${i}.png`, content: png() })
    await expect(storage.save({ taskId, fileName: 'x.png', content: png() })).rejects.toBeInstanceOf(AttachmentLimitError)
    expect(await fs.readdir(path.join(home, 'attachments', taskId))).toHaveLength(MAX_ATTACHMENTS_PER_TASK)
  })

  it('keeps path separators and control characters out of the stored file name', async () => {
    const attachment = await storage.save({ taskId, fileName: '../../etc/pa\u0000sswd.png', content: png() })
    expect(attachment.fileName).toBe('passwd.png')
  })

  it('refuses a taskId that is not a UUID', async () => {
    await expect(storage.save({ taskId: '../evil', fileName: 'a.png', content: png() })).rejects.toBeInstanceOf(RangeError)
  })

  it('removes one attachment file and row', async () => {
    const attachment = await storage.save({ taskId, fileName: 'a.png', content: png() })
    expect(await storage.remove(attachment.id)).toBe(true)
    expect(await exists(storage.filePath(attachment))).toBe(false)
    expect(store.attachments.get(attachment.id)).toBeUndefined()
  })

  it('removes the whole task directory and rows', async () => {
    await storage.save({ taskId, fileName: 'a.png', content: png() })
    await storage.save({ taskId, fileName: 'b.png', content: jpeg() })
    await storage.removeAllForTask(taskId)
    expect(await exists(path.join(home, 'attachments', taskId))).toBe(false)
    expect(store.attachments.list(taskId)).toEqual([])
  })

  it('does not fail when the task never had attachments', async () => {
    await expect(storage.removeAllForTask(taskId)).resolves.toBeUndefined()
  })
})

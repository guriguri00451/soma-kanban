import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { API_PATHS, MAX_ATTACHMENTS_PER_TASK, type UploadAttachmentResponse } from '@soma-kanban/shared'
import { PORT, TOKEN, createHarness, initRepo, useIsolatedGit, type Harness } from './test-harness.js'
import { API_BODY_LIMIT_BYTES } from '../app.js'

beforeAll(useIsolatedGit)

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)])

let h: Harness
let taskId: string
let otherTaskId: string

beforeEach(async () => {
  h = createHarness()
  const repo = initRepo(path.join(h.root, 'proj'))
  const projectId = (await h.call('POST', API_PATHS.projects, { body: { path: repo } })).body.project.id
  taskId = (await h.call('POST', API_PATHS.tasks, { body: { projectId, title: 'a' } })).body.task.id
  otherTaskId = (await h.call('POST', API_PATHS.tasks, { body: { projectId, title: 'b' } })).body.task.id
})
afterEach(async () => { await h.close() })

const upload = (id: string, body: Buffer, query = '', extra: { token?: string | null; contentType?: string } = {}) =>
  h.call('POST', `${API_PATHS.taskAttachments(id)}${query}`, { body, contentType: extra.contentType ?? 'application/octet-stream', token: extra.token })

describe('attachment upload', () => {
  it('stores a PNG and lists it', async () => {
    const res = await upload(taskId, PNG, '?fileName=shot.png')
    expect(res.status).toBe(201)
    expect(res.body.attachment).toMatchObject({ taskId, fileName: 'shot.png', mime: 'image/png', sizeBytes: PNG.length })
    const list = await h.call('GET', API_PATHS.taskAttachments(taskId))
    expect(list.body.attachments.map((a: { id: string }) => a.id)).toEqual([res.body.attachment.id])
  })

  it('stores a JPEG with image/jpeg regardless of the declared content type', async () => {
    const res = await upload(taskId, JPEG, '', { contentType: 'image/png' })
    expect(res.status).toBe(201)
    expect(res.body.attachment.mime).toBe('image/jpeg')
  })

  it('rejects content whose magic bytes are not PNG/JPEG even if declared as image/png', async () => {
    const res = await upload(taskId, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), '?fileName=a.png', { contentType: 'image/png' })
    expect(res.status).toBe(400)
  })

  it('rejects an empty body', async () => {
    expect((await upload(taskId, Buffer.alloc(0))).status).toBe(400)
  })

  it('rejects the sixth image with 4xx', async () => {
    for (let i = 0; i < MAX_ATTACHMENTS_PER_TASK; i++) expect((await upload(taskId, PNG)).status).toBe(201)
    const res = await upload(taskId, PNG)
    expect(res.status).toBe(409)
    expect((await h.call('GET', API_PATHS.taskAttachments(taskId))).body.attachments).toHaveLength(MAX_ATTACHMENTS_PER_TASK)
  })

  // 共通の本文制限（25MB）も超える大きさで、画像ルートがその制限から外れていることを確かめる
  const OVER_OLD_LIMIT_BYTES = API_BODY_LIMIT_BYTES + 1024 * 1024

  it('accepts a body over the shared 25MB API limit with Content-Length', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(OVER_OLD_LIMIT_BYTES)])
    const res = await upload(taskId, big)
    expect(res.status).toBe(201)
    expect(res.body.attachment.sizeBytes).toBe(big.length)
  })

  it('accepts a chunked body over the shared 25MB API limit without Content-Length and serves it back whole', async () => {
    const chunk = new Uint8Array(1024 * 1024)
    let sent = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent === 0) controller.enqueue(PNG)
        if (sent++ > 26) return controller.close()
        controller.enqueue(chunk)
      },
    })
    const res = await h.app.request(`http://127.0.0.1:${PORT}${API_PATHS.taskAttachments(taskId)}`, {
      method: 'POST',
      headers: { Host: `127.0.0.1:${PORT}`, Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/octet-stream' },
      body: stream,
      duplex: 'half',
    })
    expect(res.status).toBe(201)
    const { attachment } = (await res.json()) as UploadAttachmentResponse
    expect(attachment.sizeBytes).toBeGreaterThan(API_BODY_LIMIT_BYTES)
    const served = await h.call('GET', API_PATHS.taskAttachment(taskId, attachment.id))
    expect(served.bytes.length).toBe(attachment.sizeBytes)
  })

  it('answers 404 for an unknown task and 401 without a token', async () => {
    expect((await upload('nope', PNG)).status).toBe(404)
    expect((await upload(taskId, PNG, '', { token: null })).status).toBe(401)
  })

  it('never uses a traversal-like fileName for the stored path', async () => {
    const res = await upload(taskId, PNG, `?fileName=${encodeURIComponent('../../../../etc/passwd')}`)
    expect(res.status).toBe(201)
    expect(res.body.attachment.fileName).toBe('passwd')
    const stored = h.services.attachments.filePath(res.body.attachment)
    expect(stored.startsWith(h.services.attachments.taskDir(taskId))).toBe(true)
    expect(fs.existsSync(stored)).toBe(true)
  })
})

describe('attachment get and delete', () => {
  it('serves the bytes with a fixed content type and nosniff', async () => {
    const id = (await upload(taskId, PNG)).body.attachment.id
    const res = await h.call('GET', API_PATHS.taskAttachment(taskId, id))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.bytes.equals(PNG)).toBe(true)
  })

  it('answers 401 for get without a token', async () => {
    const id = (await upload(taskId, PNG)).body.attachment.id
    expect((await h.call('GET', API_PATHS.taskAttachment(taskId, id), { token: null })).status).toBe(401)
  })

  it('answers 404 for an unknown attachment id', async () => {
    expect((await h.call('GET', API_PATHS.taskAttachment(taskId, 'nope'))).status).toBe(404)
    expect((await h.call('DELETE', API_PATHS.taskAttachment(taskId, 'nope'))).status).toBe(404)
  })

  it('does not get or delete an attachment through another task', async () => {
    const id = (await upload(taskId, PNG)).body.attachment.id
    expect((await h.call('GET', API_PATHS.taskAttachment(otherTaskId, id))).status).toBe(404)
    expect((await h.call('DELETE', API_PATHS.taskAttachment(otherTaskId, id))).status).toBe(404)
    expect((await h.call('GET', API_PATHS.taskAttachment(taskId, id))).status).toBe(200)
  })

  it('does not resolve a traversal-like attachment id', async () => {
    expect((await h.call('GET', `/api/tasks/${taskId}/attachments/..%2F..%2Fx`)).status).toBe(404)
  })

  it('deletes the record and the file', async () => {
    const attachment = (await upload(taskId, PNG)).body.attachment
    const stored = h.services.attachments.filePath(attachment)
    expect((await h.call('DELETE', API_PATHS.taskAttachment(taskId, attachment.id))).status).toBe(204)
    expect(fs.existsSync(stored)).toBe(false)
    expect((await h.call('GET', API_PATHS.taskAttachment(taskId, attachment.id))).status).toBe(404)
  })

  it('answers 401 for delete without a token', async () => {
    const id = (await upload(taskId, PNG)).body.attachment.id
    expect((await h.call('DELETE', API_PATHS.taskAttachment(taskId, id), { token: null })).status).toBe(401)
  })
})

describe('replacing an attachment with the red-pen edit', () => {
  const edit = (id: string, body: Buffer, target = taskId) =>
    h.call('PUT', API_PATHS.taskAttachmentEdited(target, id), { body, contentType: 'application/octet-stream' })
  const revert = (id: string, target = taskId) => h.call('DELETE', API_PATHS.taskAttachmentEdited(target, id))
  const EDITED_PNG = Buffer.concat([PNG, Buffer.alloc(4)])

  it('serves the edited image without adding an attachment', async () => {
    const id = (await upload(taskId, PNG)).body.attachment.id
    const res = await edit(id, EDITED_PNG)
    expect(res.status).toBe(200)
    expect(res.body.attachment.edited).toMatchObject({ mime: 'image/png', sizeBytes: EDITED_PNG.length, revision: 1 })
    expect((await h.call('GET', API_PATHS.taskAttachments(taskId))).body.attachments).toHaveLength(1)
    expect((await h.call('GET', API_PATHS.taskAttachment(taskId, id))).bytes.equals(EDITED_PNG)).toBe(true)
  })

  it('accepts an edit even when the task is at the attachment limit', async () => {
    const ids: string[] = []
    for (let i = 0; i < MAX_ATTACHMENTS_PER_TASK; i++) ids.push((await upload(taskId, PNG)).body.attachment.id)
    expect((await edit(ids[0]!, EDITED_PNG)).status).toBe(200)
  })

  it('overwrites the previous edit and bumps the revision on a second edit', async () => {
    const id = (await upload(taskId, PNG)).body.attachment.id
    await edit(id, EDITED_PNG)
    const second = Buffer.concat([PNG, Buffer.alloc(9)])
    expect((await edit(id, second)).body.attachment.edited.revision).toBe(2)
    expect((await h.call('GET', API_PATHS.taskAttachment(taskId, id))).bytes.equals(second)).toBe(true)
  })

  it('removes the old edited file when the edit changes from png to jpeg', async () => {
    const attachment = (await upload(taskId, PNG)).body.attachment
    const firstEdit = (await edit(attachment.id, EDITED_PNG)).body.attachment
    const pngPath = h.services.attachments.filePath(firstEdit)
    const res = await edit(attachment.id, JPEG)
    expect(res.body.attachment.edited.mime).toBe('image/jpeg')
    expect(fs.existsSync(pngPath)).toBe(false)
    const served = await h.call('GET', API_PATHS.taskAttachment(taskId, attachment.id))
    expect(served.headers.get('content-type')).toBe('image/jpeg')
  })

  it('reverts to the original and keeps the original file throughout', async () => {
    const attachment = (await upload(taskId, PNG)).body.attachment
    const edited = (await edit(attachment.id, EDITED_PNG)).body.attachment
    const editedPath = h.services.attachments.filePath(edited)
    const res = await revert(attachment.id)
    expect(res.status).toBe(200)
    expect(res.body.attachment.edited).toBeUndefined()
    expect(fs.existsSync(editedPath)).toBe(false)
    expect((await h.call('GET', API_PATHS.taskAttachment(taskId, attachment.id))).bytes.equals(PNG)).toBe(true)
  })

  it('answers revert on an unedited attachment with the attachment unchanged', async () => {
    const attachment = (await upload(taskId, PNG)).body.attachment
    const res = await revert(attachment.id)
    expect(res.status).toBe(200)
    expect(res.body.attachment).toEqual(attachment)
  })

  it('rejects a non-image edit with 400 and keeps the original', async () => {
    const id = (await upload(taskId, PNG)).body.attachment.id
    expect((await edit(id, Buffer.from('<svg/>'))).status).toBe(400)
    expect((await h.call('GET', API_PATHS.taskAttachment(taskId, id))).bytes.equals(PNG)).toBe(true)
  })

  it('accepts an edit over the shared 25MB API limit', async () => {
    const id = (await upload(taskId, PNG)).body.attachment.id
    expect((await edit(id, Buffer.concat([PNG, Buffer.alloc(API_BODY_LIMIT_BYTES + 1024 * 1024)]))).status).toBe(200)
  })

  it('does not edit or revert an attachment through another task', async () => {
    const id = (await upload(taskId, PNG)).body.attachment.id
    expect((await edit(id, EDITED_PNG, otherTaskId)).status).toBe(404)
    expect((await revert(id, otherTaskId)).status).toBe(404)
  })

  it('answers 401 without a token', async () => {
    const id = (await upload(taskId, PNG)).body.attachment.id
    const res = await h.call('PUT', API_PATHS.taskAttachmentEdited(taskId, id), { body: EDITED_PNG, contentType: 'application/octet-stream', token: null })
    expect(res.status).toBe(401)
  })

  it('deletes both the original and the edited file with the attachment', async () => {
    const attachment = (await upload(taskId, PNG)).body.attachment
    const edited = (await edit(attachment.id, EDITED_PNG)).body.attachment
    const paths = [h.services.attachments.originalFilePath(attachment), h.services.attachments.filePath(edited)]
    expect((await h.call('DELETE', API_PATHS.taskAttachment(taskId, attachment.id))).status).toBe(204)
    expect(paths.map((p) => fs.existsSync(p))).toEqual([false, false])
  })
})

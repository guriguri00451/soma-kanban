import { describe, expect, it } from 'vitest'
import { createApiClient } from '../api/client'
import { createMockServer } from '../../dev/mock-api'
import { createFixtures } from '../../dev/fixtures'
import { AttachmentsStore } from './attachments.svelte'

const image = (name: string, size: number) => new File([new Uint8Array(size)], name, { type: 'image/png' })

function setup() {
  const fixtures = createFixtures()
  fixtures.attachments = []
  const server = createMockServer(fixtures)
  const store = new AttachmentsStore(createApiClient({ fetch: server.fetch }))
  const taskId = fixtures.tasks[0]!.id
  return { server, store, taskId }
}

describe('AttachmentsStore.uploadMany', () => {
  it('uploads the original first and then replaces it with the red-pen edit, so it can still be reverted', async () => {
    const { server, store, taskId } = setup()
    await store.uploadMany(taskId, [{ original: image('shot.png', 10), edited: image('shot-edited.png', 20) }])
    const [attachment] = store.forTask(taskId)
    expect(attachment).toMatchObject({ fileName: 'shot.png', sizeBytes: 10, edited: { sizeBytes: 20, revision: 1 } })
    expect(server.requests.filter((r) => r.includes('attachments'))).toEqual([
      `POST /api/tasks/${taskId}/attachments`,
      `PUT /api/tasks/${taskId}/attachments/${attachment!.id}/edited`,
    ])
  })

  it('reports a failed replacement without dropping the uploaded original', async () => {
    const { server, store, taskId } = setup()
    server.failNext('PUT', 'bad_request', '画像が空です')
    await store.uploadMany(taskId, [{ original: image('shot.png', 10), edited: image('shot-edited.png', 20) }])
    expect(store.count(taskId)).toBe(1)
    expect(store.lastError?.message).toContain('「shot.png」の赤ペン編集: 画像が空です')
  })
})

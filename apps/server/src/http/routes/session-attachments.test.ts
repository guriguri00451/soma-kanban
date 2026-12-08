import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { API_PATHS } from '@soma-kanban/shared'
import { createHarness, initRepo, useIsolatedGit, type Harness } from './test-harness.js'

beforeAll(useIsolatedGit)

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

let h: Harness
let repo: string
let projectId: string
let taskId: string

beforeEach(async () => {
  h = createHarness()
  repo = initRepo(path.join(h.root, 'proj'))
  projectId = (await h.call('POST', API_PATHS.projects, { body: { path: repo } })).body.project.id
  taskId = (await h.call('POST', API_PATHS.tasks, { body: { projectId, title: 'a', createWorktree: false } })).body.task.id
})
afterEach(async () => { await h.close() })

const upload = () => h.call('POST', `${API_PATHS.taskAttachments(taskId)}?fileName=a.png`, { body: PNG, contentType: 'application/octet-stream' })

/** 本物のエージェントを起動せず、セッション行だけ作って running にする。write は PTY が無いので失敗しうるため、書き込みはスタブする */
function seedRunningSession(command: string) {
  const preset = h.services.store.presets.create({ name: command, command, args: [], env: {} })
  const session = h.services.store.sessions.create({ taskId, presetId: preset.id })
  h.services.store.sessions.updateStatus(session.id, 'running', { pid: 1 })
  const written: string[] = []
  h.services.sessions.write = (_id: string, data: string) => { written.push(data) }
  return { sessionId: session.id, written }
}

describe('POST /api/sessions/:id/attachments', () => {
  it('copies the image into the workdir and writes its path once with a single Enter', async () => {
    const { sessionId, written } = seedRunningSession('claude')
    const attachment = (await upload()).body.attachment

    const res = await h.call('POST', API_PATHS.sessionAttachments(sessionId))

    expect(res.status).toBe(200)
    expect(res.body.delivery).toEqual({ status: 'delivered', count: 1 })
    const copied = path.join(fs.realpathSync(repo), '.soma', 'attachments', `${attachment.id}.png`)
    expect(fs.existsSync(copied)).toBe(true)
    expect(written).toHaveLength(1)
    expect(written[0]).toContain(`"${copied}"`)
    expect(written[0]!.endsWith('\r')).toBe(true)
    expect(written[0]!.slice(0, -1)).not.toMatch(/[\r\n\u001b]/)
  })

  it('does not write for a preset without image support and says why', async () => {
    const { sessionId, written } = seedRunningSession('codex')
    await upload()
    const res = await h.call('POST', API_PATHS.sessionAttachments(sessionId))
    expect(res.status).toBe(200)
    expect(res.body.delivery).toMatchObject({ status: 'skipped', reason: 'unsupported_preset' })
    expect(res.body.delivery.message).not.toContain(repo)
    expect(written).toEqual([])
    expect(fs.existsSync(path.join(repo, '.soma', 'attachments'))).toBe(false)
  })

  it('reports no_attachments when the task has no images', async () => {
    const { sessionId, written } = seedRunningSession('claude')
    const res = await h.call('POST', API_PATHS.sessionAttachments(sessionId))
    expect(res.body.delivery).toMatchObject({ status: 'skipped', reason: 'no_attachments' })
    expect(written).toEqual([])
  })

  it('reports copy_failed without leaking paths when the stored file is gone', async () => {
    const { sessionId, written } = seedRunningSession('claude')
    const attachment = (await upload()).body.attachment
    fs.rmSync(h.services.attachments.filePath(attachment))
    const res = await h.call('POST', API_PATHS.sessionAttachments(sessionId))
    expect(res.body.delivery).toMatchObject({ status: 'skipped', reason: 'copy_failed' })
    expect(JSON.stringify(res.body)).not.toContain(h.root)
    expect(written).toEqual([])
  })

  it('returns 409 for a session that is not running', async () => {
    const { sessionId } = seedRunningSession('claude')
    h.services.store.sessions.updateStatus(sessionId, 'exited', { exitCode: 0 })
    expect((await h.call('POST', API_PATHS.sessionAttachments(sessionId))).status).toBe(409)
  })

  it('removes the workdir copy when the attachment is deleted', async () => {
    const { sessionId } = seedRunningSession('claude')
    const attachment = (await upload()).body.attachment
    await h.call('POST', API_PATHS.sessionAttachments(sessionId))
    const copied = path.join(fs.realpathSync(repo), '.soma', 'attachments', `${attachment.id}.png`)

    await h.call('DELETE', API_PATHS.taskAttachment(taskId, attachment.id))

    expect(fs.existsSync(copied)).toBe(false)
  })

  it('swaps the delivered workdir copy for the edited version without writing to the session', async () => {
    const { sessionId, written } = seedRunningSession('claude')
    const attachment = (await upload()).body.attachment
    await h.call('POST', API_PATHS.sessionAttachments(sessionId))
    const dir = path.join(fs.realpathSync(repo), '.soma', 'attachments')
    const writesBefore = written.length

    const edited = Buffer.concat([PNG, Buffer.alloc(4)])
    await h.call('PUT', API_PATHS.taskAttachmentEdited(taskId, attachment.id), { body: edited, contentType: 'application/octet-stream' })

    expect(fs.readdirSync(dir)).toEqual([`${attachment.id}-edited-1.png`])
    expect(fs.readFileSync(path.join(dir, `${attachment.id}-edited-1.png`)).equals(edited)).toBe(true)
    expect(written).toHaveLength(writesBefore)

    await h.call('DELETE', API_PATHS.taskAttachmentEdited(taskId, attachment.id))
    expect(fs.readdirSync(dir)).toEqual([`${attachment.id}.png`])
  })

  it('does not copy into the workdir on edit when the image was never delivered', async () => {
    const attachment = (await upload()).body.attachment
    await h.call('PUT', API_PATHS.taskAttachmentEdited(taskId, attachment.id), { body: PNG, contentType: 'application/octet-stream' })
    expect(fs.existsSync(path.join(repo, '.soma', 'attachments'))).toBe(false)
  })

  it('delivers the edited version when sent after an edit', async () => {
    const { sessionId, written } = seedRunningSession('claude')
    const attachment = (await upload()).body.attachment
    await h.call('PUT', API_PATHS.taskAttachmentEdited(taskId, attachment.id), { body: PNG, contentType: 'application/octet-stream' })
    await h.call('POST', API_PATHS.sessionAttachments(sessionId))
    expect(written[0]).toContain(`${attachment.id}-edited-1.png`)
  })

  it('removes the workdir copies when the task is deleted', async () => {
    const { sessionId } = seedRunningSession('claude')
    const attachment = (await upload()).body.attachment
    await h.call('POST', API_PATHS.sessionAttachments(sessionId))
    h.services.store.sessions.updateStatus(sessionId, 'exited', { exitCode: 0 })
    const copied = path.join(fs.realpathSync(repo), '.soma', 'attachments', `${attachment.id}.png`)

    await h.call('DELETE', API_PATHS.task(taskId))

    expect(fs.existsSync(copied)).toBe(false)
  })

  it('still deletes the attachment when the workdir copy cannot be removed', async () => {
    const { sessionId } = seedRunningSession('claude')
    const attachment = (await upload()).body.attachment
    await h.call('POST', API_PATHS.sessionAttachments(sessionId))
    const copied = path.join(fs.realpathSync(repo), '.soma', 'attachments', `${attachment.id}.png`)
    fs.rmSync(copied)
    fs.mkdirSync(path.join(copied, 'inner'), { recursive: true }) // rm（非 recursive）は EISDIR/ENOTEMPTY で失敗する

    const res = await h.call('DELETE', API_PATHS.taskAttachment(taskId, attachment.id))

    expect(res.status).toBe(204)
    expect(h.services.store.attachments.get(attachment.id)).toBeUndefined()
  })

  it('still deletes the task when a workdir copy cannot be removed', async () => {
    const { sessionId } = seedRunningSession('claude')
    const attachment = (await upload()).body.attachment
    await h.call('POST', API_PATHS.sessionAttachments(sessionId))
    h.services.store.sessions.updateStatus(sessionId, 'exited', { exitCode: 0 })
    const copied = path.join(fs.realpathSync(repo), '.soma', 'attachments', `${attachment.id}.png`)
    fs.rmSync(copied)
    fs.mkdirSync(path.join(copied, 'inner'), { recursive: true })

    expect((await h.call('DELETE', API_PATHS.task(taskId))).status).toBe(204)
  })

  it('does not create .soma/attachments just to clean up', async () => {
    const attachment = (await upload()).body.attachment
    await h.call('DELETE', API_PATHS.taskAttachment(taskId, attachment.id))
    expect(fs.existsSync(path.join(repo, '.soma'))).toBe(false)
  })
})

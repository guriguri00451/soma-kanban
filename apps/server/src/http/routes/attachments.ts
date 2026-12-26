import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { Readable } from 'node:stream'
import type { Context, Hono } from 'hono'
import {
  API_PATHS, MAX_ATTACHMENTS_PER_TASK,
  type EditAttachmentResponse, type ListAttachmentsResponse, type TaskAttachment, type UploadAttachmentResponse,
} from '@soma-kanban/shared'
import { removeAttachmentCopies, replaceAttachmentCopy } from '../../attachments/workdir.js'
import { AttachmentRejectedError, type ImageSource } from '../../attachments/storage.js'
import { AttachmentLimitError } from '../../store/repos.js'
import type { AppServices } from '../../services.js'
import type { AppEnv } from '../app.js'
import { ApiRequestError, badRequest, created, found, noContent, notFound, pathId } from './validate.js'

const MAX_QUERY_FILE_NAME_LENGTH = 1_000

const attachmentLimit = () => new ApiRequestError(409, 'conflict', `添付は 1 タスクにつき ${MAX_ATTACHMENTS_PER_TASK} 枚までです`)

/** 本文はメモリに溜めず、ストリームのまま保存処理へ渡す（サイズ上限なし） */
function bodyOf(c: Context): ImageSource {
  return (c.req.raw.body as ImageSource | null) ?? Buffer.alloc(0)
}

/** 添付 ID はタスクとの組で引く。他タスクの ID は「存在しない」と区別しない */
function findOwned(services: AppServices, taskId: string, attachmentId: string) {
  const attachment = services.store.attachments.get(attachmentId)
  if (!attachment || attachment.taskId !== taskId) throw notFound('添付画像')
  return attachment
}

function rejectedImage(error: AttachmentRejectedError): ApiRequestError {
  return badRequest(error.reason === 'empty' ? '画像が空です' : 'PNG か JPEG の画像だけ添付できます')
}

export function registerAttachmentRoutes(app: Hono<AppEnv>, services: AppServices): void {
  const { store, attachments } = services
  const workdirOf = (taskId: string) => {
    const task = found(store.tasks.get(taskId), 'タスク')
    return task.worktreePath ?? store.projects.get(task.projectId)?.path
  }
  const syncWorkdirCopy = (previous: TaskAttachment, next: TaskAttachment) =>
    replaceAttachmentCopy(workdirOf(next.taskId), previous, next, (a) => attachments.filePath({ ...a, taskId: next.taskId }))

  app.get(API_PATHS.taskAttachments(':id'), (c) => {
    const task = found(store.tasks.get(pathId(c, 'タスク')), 'タスク')
    return c.json<ListAttachmentsResponse>({ attachments: store.attachments.list(task.id) })
  })

  // multipart ではなく生の本文。ファイル名はクエリ `fileName`（表示用で、保存名には使わない）
  app.post(API_PATHS.taskAttachments(':id'), async (c) => {
    const task = found(store.tasks.get(pathId(c, 'タスク')), 'タスク')
    // 本文を読む前に枚数を見て無駄な読み込みを避ける（最終判定は save のトランザクション内）
    if (store.attachments.list(task.id).length >= MAX_ATTACHMENTS_PER_TASK) throw attachmentLimit()
    const fileName = (c.req.query('fileName') ?? 'image').slice(0, MAX_QUERY_FILE_NAME_LENGTH)
    const content = bodyOf(c)
    try {
      const attachment = await attachments.save({ taskId: task.id, fileName, content })
      return created<UploadAttachmentResponse>(c, { attachment })
    } catch (error) {
      if (error instanceof AttachmentLimitError) throw attachmentLimit()
      if (error instanceof AttachmentRejectedError) throw rejectedImage(error)
      throw error
    }
  })

  // 赤ペン後の画像で置き換える。本文は POST と同じく生の画像。添付の枚数は変わらないので上限は見ない
  app.put(API_PATHS.taskAttachmentEdited(':id', ':attachmentId'), async (c) => {
    const previous = findOwned(services, pathId(c, 'タスク'), pathId(c, '添付画像', 'attachmentId'))
    const content = bodyOf(c)
    let attachment: TaskAttachment | undefined
    try {
      attachment = await attachments.saveEdited(previous.id, content)
    } catch (error) {
      if (error instanceof AttachmentRejectedError) throw rejectedImage(error)
      throw error
    }
    if (!attachment) throw notFound('添付画像')
    await syncWorkdirCopy(previous, attachment)
    return c.json<EditAttachmentResponse>({ attachment })
  })

  app.delete(API_PATHS.taskAttachmentEdited(':id', ':attachmentId'), async (c) => {
    const previous = findOwned(services, pathId(c, 'タスク'), pathId(c, '添付画像', 'attachmentId'))
    if (!previous.edited) return c.json<EditAttachmentResponse>({ attachment: previous })
    const attachment = await attachments.revertEdited(previous.id)
    if (!attachment) throw notFound('添付画像')
    await syncWorkdirCopy(previous, attachment)
    return c.json<EditAttachmentResponse>({ attachment })
  })

  app.get(API_PATHS.taskAttachment(':id', ':attachmentId'), async (c) => {
    const attachment = findOwned(services, pathId(c, 'タスク'), pathId(c, '添付画像', 'attachmentId'))
    const filePath = attachments.filePath(attachment)
    let sizeBytes: number
    try {
      sizeBytes = (await fsp.stat(filePath)).size
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw notFound('添付画像')
      throw error
    }
    // 大きい画像をまるごとメモリに読まないよう、ファイルからそのまま流す
    return new Response(Readable.toWeb(fs.createReadStream(filePath)) as ReadableStream<Uint8Array>, {
      headers: {
        // mime は保存時にマジックバイトで確定済みの値
        'Content-Type': attachment.edited?.mime ?? attachment.mime,
        'Content-Length': String(sizeBytes),
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': 'sandbox',
        'Cache-Control': 'private, no-store',
      },
    })
  })

  app.delete(API_PATHS.taskAttachment(':id', ':attachmentId'), async (c) => {
    const attachment = findOwned(services, pathId(c, 'タスク'), pathId(c, '添付画像', 'attachmentId'))
    await removeAttachmentCopies(workdirOf(attachment.taskId), [attachment])
    await attachments.remove(attachment.id)
    return noContent(c)
  })
}

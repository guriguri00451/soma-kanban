import type { Hono } from 'hono'
import {
  API_PATHS,
  type GetPlayStateResponse,
  type StartPlayResponse,
  type StopPlayResponse,
} from '@soma-kanban/shared'
import { PlayStartError } from '../../play/index.js'
import type { AppServices } from '../../services.js'
import type { AppEnv } from '../app.js'
import { ApiRequestError, found, pathId, redactPaths } from './validate.js'

export function registerPlayRoutes(app: Hono<AppEnv>, services: AppServices): void {
  const { store, play } = services

  const requireTask = (taskId: string) => found(store.tasks.get(taskId), 'タスク')

  app.post(API_PATHS.taskPlay(':id'), async (c) => {
    const task = requireTask(pathId(c, 'タスク'))
    try {
      return c.json<StartPlayResponse>({ play: await play.start(task.id) })
    } catch (error) {
      // PlayService のメッセージは作業ディレクトリのパスを含み得るので、伏せてから返す
      if (error instanceof PlayStartError) {
        throw new ApiRequestError(422, 'play_failed', `Play を起動できません: ${describePlayError(error)}`)
      }
      throw error
    }
  })

  app.get(API_PATHS.taskPlay(':id'), (c) => {
    const task = requireTask(pathId(c, 'タスク'))
    return c.json<GetPlayStateResponse>({ play: play.get(task.id) })
  })

  app.post(API_PATHS.taskPlayStop(':id'), async (c) => {
    const task = requireTask(pathId(c, 'タスク'))
    return c.json<StopPlayResponse>({ play: await play.stop(task.id) })
  })
}

const describePlayError = (error: PlayStartError): string => redactPaths(error.message).slice(0, 300)

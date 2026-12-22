import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Hono } from 'hono'
import {
  API_PATHS,
  isFinishMode,
  validateSharedFiles,
  type CreateProjectResponse,
  type CreateScanRootResponse,
  type GetPlayConfigResponse,
  type ListProjectsResponse,
  type ListScanRootsResponse,
  type UpdateProjectResponse,
  type RescanResponse,
  type UpdatePlayConfigResponse,
} from '@soma-kanban/shared'
import { resolveManualProject, syncScanRoot } from '../../git/index.js'
import type { AppServices } from '../../services.js'
import type { AppEnv } from '../app.js'
import { stopTaskActivity } from './cleanup.js'
import {
  badRequest, conflict, created, found, noContent, optionalBooleanField, optionalStringField, pathId, readJsonBody, stringField,
} from './validate.js'

const MAX_PATH_LENGTH = 4096
const MAX_NAME_LENGTH = 200
const MAX_PLAY_COMMAND_LENGTH = 1024
const MAX_READY_PATTERN_LENGTH = 256

/** プロジェクト名は worktree の保存先パスの一部になるため、ディレクトリを抜けられる文字を許さない */
function checkProjectName(name: string): string {
  if (name === '.' || name === '..' || /[\\/]/.test(name)) {
    throw badRequest('name に / \\ や . .. は使えません')
  }
  return name
}

// UI からは「~/orca」のように入力される。fs はシェルではないので自前で展開する
function expandHome(inputPath: string): string {
  if (inputPath === '~') return os.homedir()
  if (inputPath.startsWith('~/')) return path.join(os.homedir(), inputPath.slice(2))
  return inputPath
}

export function registerProjectRoutes(app: Hono<AppEnv>, services: AppServices): void {
  const { store } = services

  app.get(API_PATHS.projects, (c) => c.json<ListProjectsResponse>({ projects: store.projects.list() }))

  app.post(API_PATHS.projects, async (c) => {
    const body = await readJsonBody(c)
    const inputPath = stringField(body, 'path', { min: 1, max: MAX_PATH_LENGTH })
    const name = optionalStringField(body, 'name', { min: 1, max: MAX_NAME_LENGTH, trim: true })
    const repo = await resolveManualProject(inputPath).catch(() => {
      // 原因（存在しない・git ではない）に関わらずパスはメッセージに入れない
      throw badRequest('path が git リポジトリとして解決できません')
    })
    if (store.projects.findByPath(repo.path)) throw conflict('このパスは既に登録されています')
    const project = store.projects.create({
      name: checkProjectName(name ?? repo.name),
      path: repo.path,
      source: 'manual',
    })
    return created(c, { project } satisfies CreateProjectResponse)
  })

  app.patch(API_PATHS.project(':id'), async (c) => {
    const project = found(store.projects.get(pathId(c, 'プロジェクト')), 'プロジェクト')
    const body = await readJsonBody(c)
    const isActive = optionalBooleanField(body, 'isActive')
    const { finishMode } = body
    if (finishMode !== undefined && !isFinishMode(finishMode)) throw badRequest('finishMode は pr か merge にしてください')
    let sharedFiles: string[] | undefined
    if (body.sharedFiles !== undefined) {
      const result = validateSharedFiles(body.sharedFiles)
      if (!result.ok) throw badRequest(result.reason)
      sharedFiles = result.value
    }
    if (isActive === undefined && finishMode === undefined && sharedFiles === undefined) {
      throw badRequest('isActive・finishMode・sharedFiles のどれかが必要です')
    }
    return c.json<UpdateProjectResponse>({ project: store.projects.update(project.id, { isActive, finishMode, sharedFiles })! })
  })

  app.post(API_PATHS.projectsRescan, async (c) => {
    for (const root of store.scanRoots.list()) {
      // 1つのルートが消えていても、他のルートの更新は続ける
      await syncScanRoot(store, root).catch((error: unknown) => {
        console.warn(`rescan skipped for ${root.path}: ${error instanceof Error ? error.message : String(error)}`)
      })
    }
    return c.json<RescanResponse>({ projects: store.projects.list() })
  })

  app.delete(API_PATHS.project(':id'), async (c) => {
    const project = found(store.projects.get(pathId(c, 'プロジェクト')), 'プロジェクト')
    for (const task of store.tasks.list({ projectId: project.id })) {
      await stopTaskActivity(services, task.id)
    }
    store.projects.delete(project.id)
    return noContent(c)
  })

  app.get(API_PATHS.projectPlayConfig(':id'), (c) => {
    const project = found(store.projects.get(pathId(c, 'プロジェクト')), 'プロジェクト')
    const config = store.playConfigs.get(project.id) ?? { projectId: project.id }
    return c.json<GetPlayConfigResponse>({ config })
  })

  app.put(API_PATHS.projectPlayConfig(':id'), async (c) => {
    const project = found(store.projects.get(pathId(c, 'プロジェクト')), 'プロジェクト')
    const body = await readJsonBody(c)
    // 空文字は「未設定（自動判定に戻す）」として扱う
    const command = optionalStringField(body, 'command', { max: MAX_PLAY_COMMAND_LENGTH })
    const readyPattern = optionalStringField(body, 'readyPattern', { max: MAX_READY_PATTERN_LENGTH })
    if (readyPattern) {
      try {
        new RegExp(readyPattern)
      } catch {
        throw badRequest('readyPattern が正規表現として不正です')
      }
    }
    const config = store.playConfigs.upsert(project.id, {
      command: command || undefined,
      readyPattern: readyPattern || undefined,
    })
    return c.json<UpdatePlayConfigResponse>({ config })
  })

  app.get(API_PATHS.scanRoots, (c) => c.json<ListScanRootsResponse>({ scanRoots: store.scanRoots.list() }))

  app.post(API_PATHS.scanRoots, async (c) => {
    const body = await readJsonBody(c)
    const inputPath = expandHome(stringField(body, 'path', { min: 1, max: MAX_PATH_LENGTH }))
    const real = await fs.realpath(inputPath).catch(() => undefined)
    const isDirectory = real !== undefined && (await fs.stat(real).then((s) => s.isDirectory(), () => false))
    if (real === undefined || !isDirectory) throw badRequest('path は存在するディレクトリにしてください')
    if (store.scanRoots.list().some((root) => root.path === real)) throw conflict('このパスは既に登録されています')
    const scanRoot = store.scanRoots.create({ path: real })
    await syncScanRoot(store, scanRoot).catch((error: unknown) => {
      console.warn(`initial scan failed: ${error instanceof Error ? error.message : String(error)}`)
    })
    return created(c, { scanRoot } satisfies CreateScanRootResponse)
  })

  app.delete(API_PATHS.scanRoot(':id'), (c) => {
    // projects.root_id は ON DELETE SET NULL なので、スキャン由来のプロジェクトとタスクは残る
    found(store.scanRoots.delete(pathId(c, 'ScanRoot')) ? true : undefined, 'ScanRoot')
    return noContent(c)
  })
}

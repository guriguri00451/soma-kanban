import type { Hono } from 'hono'
import {
  API_PATHS, MAX_GITHUB_LABELS, isValidBranchName, isValidGithubLabel,
  type GetGithubSettingsResponse, type ProjectGithubSettings, type RetryTaskGithubResponse, type UpdateGithubSettingsResponse,
} from '@soma-kanban/shared'
import { GithubTaskError } from '../../github/index.js'
import type { AppServices } from '../../services.js'
import type { AppEnv } from '../app.js'
import { badRequest, conflict, found, pathId, readJsonBody, requireRecord, ApiRequestError } from './validate.js'

function parseSettings(body: Record<string, unknown>): ProjectGithubSettings {
  const { isIssueEnabled, isPrEnabled, baseBranch, labels } = body
  if (typeof isIssueEnabled !== 'boolean') throw badRequest('isIssueEnabled は真偽値にしてください')
  if (typeof isPrEnabled !== 'boolean') throw badRequest('isPrEnabled は真偽値にしてください')
  let normalizedBase: string | undefined
  if (baseBranch !== undefined && baseBranch !== '') {
    if (typeof baseBranch !== 'string' || !isValidBranchName(baseBranch.trim())) throw badRequest('baseBranch がブランチ名として不正です')
    normalizedBase = baseBranch.trim()
  }
  if (!Array.isArray(labels) || labels.length > MAX_GITHUB_LABELS) {
    throw badRequest(`labels は ${MAX_GITHUB_LABELS} 件までの配列にしてください`)
  }
  const normalizedLabels: string[] = []
  for (const label of labels) {
    if (typeof label !== 'string' || !isValidGithubLabel(label.trim())) throw badRequest('labels に使えない文字列があります（空・カンマ・制御文字は不可）')
    if (!normalizedLabels.some((existing) => existing.toLowerCase() === label.trim().toLowerCase())) normalizedLabels.push(label.trim())
  }
  return { isIssueEnabled, isPrEnabled, ...(normalizedBase !== undefined && { baseBranch: normalizedBase }), labels: normalizedLabels }
}

/** GithubTaskError を HTTP のエラーへ。どの操作も認証は既存の `/api/*` のミドルウェアが済ませている */
export function toGithubApiError(error: GithubTaskError): ApiRequestError {
  switch (error.kind) {
    case 'repository_mismatch': return badRequest(error.message)
    case 'duplicate':
    case 'nothing_to_retry':
    case 'disabled':
    case 'not_done': return conflict(error.message)
    default: return new ApiRequestError(422, 'github_error', error.message)
  }
}

export function registerGithubRoutes(app: Hono<AppEnv>, services: AppServices): void {
  const { store, github } = services

  app.get(API_PATHS.projectGithubSettings(':id'), (c) => {
    const project = found(store.projects.get(pathId(c, 'プロジェクト')), 'プロジェクト')
    return c.json<GetGithubSettingsResponse>({ settings: store.githubSettings.get(project.id) })
  })

  app.put(API_PATHS.projectGithubSettings(':id'), async (c) => {
    const project = found(store.projects.get(pathId(c, 'プロジェクト')), 'プロジェクト')
    const settings = parseSettings(requireRecord(await readJsonBody(c), 'リクエスト本文'))
    return c.json<UpdateGithubSettingsResponse>({ settings: store.githubSettings.upsert(project.id, settings) })
  })

  app.post(API_PATHS.taskGithubRetry(':id'), async (c) => {
    const id = pathId(c, 'タスク')
    try {
      return c.json<RetryTaskGithubResponse>({ task: found(await github.retry(id), 'タスク') })
    } catch (error) {
      if (error instanceof GithubTaskError) throw toGithubApiError(error)
      throw error
    }
  })
}

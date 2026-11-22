import type { Hono } from 'hono'
import {
  API_PATHS,
  type AgentPreset,
  type CreatePresetResponse,
  type ListPresetsResponse,
  type UpdatePresetResponse,
} from '@soma-kanban/shared'
import type { AppServices } from '../../services.js'
import type { AppEnv } from '../app.js'
import { hasLiveSession } from './cleanup.js'
import {
  badRequest, checkString, conflict, created, found, noContent, optionalStringField, pathId,
  readJsonBody, requireRecord, stringField,
} from './validate.js'

const MAX_NAME_LENGTH = 200
const MAX_COMMAND_LENGTH = 1024
const MAX_ARGS = 100
const MAX_ARG_LENGTH = 4096
const MAX_ENV_ENTRIES = 100
const MAX_ENV_VALUE_LENGTH = 4096
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
// SOMA_* は SessionManager が hook 用の認証情報を入れる名前空間。プリセットから触らせない
const RESERVED_ENV_PREFIX = 'SOMA_'

function parseArgs(value: unknown): string[] {
  if (!Array.isArray(value)) throw badRequest('args は文字列の配列にしてください')
  if (value.length > MAX_ARGS) throw badRequest(`args は ${MAX_ARGS} 個以下にしてください`)
  return value.map((arg, index) => checkString(arg, `args[${index}]`, { max: MAX_ARG_LENGTH }))
}

function parseEnv(value: unknown): Record<string, string> {
  const record = requireRecord(value, 'env')
  const entries = Object.entries(record)
  if (entries.length > MAX_ENV_ENTRIES) throw badRequest(`env は ${MAX_ENV_ENTRIES} 個以下にしてください`)
  const env: Record<string, string> = {}
  for (const [key, entry] of entries) {
    if (!ENV_KEY_PATTERN.test(key)) throw badRequest(`env のキーが不正です: ${key.slice(0, 50)}`)
    if (key.startsWith(RESERVED_ENV_PREFIX)) throw badRequest(`env のキーは ${RESERVED_ENV_PREFIX} で始められません`)
    env[key] = checkString(entry, `env.${key}`, { max: MAX_ENV_VALUE_LENGTH })
  }
  return env
}

const parseCommand = (body: Record<string, unknown>): string => {
  const command = stringField(body, 'command', { min: 1, max: MAX_COMMAND_LENGTH })
  if (command.trim() === '') throw badRequest('command が空です')
  return command
}

export function registerPresetRoutes(app: Hono<AppEnv>, services: AppServices): void {
  const { store } = services

  app.get(API_PATHS.presets, (c) => c.json<ListPresetsResponse>({ presets: store.presets.list() }))

  app.post(API_PATHS.presets, async (c) => {
    const body = await readJsonBody(c)
    const preset = store.presets.create({
      name: stringField(body, 'name', { min: 1, max: MAX_NAME_LENGTH, trim: true }),
      command: parseCommand(body),
      args: body.args === undefined ? [] : parseArgs(body.args),
      env: body.env === undefined ? {} : parseEnv(body.env),
    })
    return created(c, { preset } satisfies CreatePresetResponse)
  })

  app.patch(API_PATHS.preset(':id'), async (c) => {
    const id = pathId(c, 'プリセット')
    found(store.presets.get(id), 'プリセット')
    const body = await readJsonBody(c)
    const patch: Partial<Omit<AgentPreset, 'id'>> = {}
    const name = optionalStringField(body, 'name', { min: 1, max: MAX_NAME_LENGTH, trim: true })
    if (name !== undefined) patch.name = name
    if (body.command !== undefined) patch.command = parseCommand(body)
    if (body.args !== undefined) patch.args = parseArgs(body.args)
    if (body.env !== undefined) patch.env = parseEnv(body.env)
    const preset = found(store.presets.update(id, patch), 'プリセット')
    return c.json<UpdatePresetResponse>({ preset })
  })

  app.delete(API_PATHS.preset(':id'), (c) => {
    const id = pathId(c, 'プリセット')
    found(store.presets.get(id), 'プリセット')
    if (hasLiveSession(services, { presetId: id })) {
      throw conflict('実行中のセッションがあるプリセットは削除できません')
    }
    store.presets.delete(id)
    return noContent(c)
  })
}

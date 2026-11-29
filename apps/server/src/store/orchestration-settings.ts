import fs from 'node:fs/promises'
import path from 'node:path'
import {
  isOrchestrationPresetSlot, isValidModelName,
  type OrchestrationModelSettings, type OrchestrationPresetSettings, type OrchestrationSettings,
} from '@soma-kanban/shared'
import { writeFileAtomic } from '../ai/context-store.js'

const SETTINGS_FILE = 'orchestration-settings.json'

export class InvalidOrchestrationSettingsError extends Error {
  constructor(message = 'presets の枠または preset ID が正しくありません') {
    super(message)
    this.name = 'InvalidOrchestrationSettingsError'
  }
}

export interface OrchestrationSettingsStore {
  get(): Promise<OrchestrationSettings>
  /** 未知の枠・存在しない preset ID は InvalidOrchestrationSettingsError。保存前に全件を検証する */
  set(presets: unknown, isKnownPresetId: (id: string) => boolean, models?: unknown): Promise<OrchestrationSettings>
}

function validatePresets(value: unknown, isKnownPresetId: (id: string) => boolean): OrchestrationPresetSettings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new InvalidOrchestrationSettingsError()
  const presets: OrchestrationPresetSettings = {}
  for (const [slot, presetId] of Object.entries(value)) {
    if (!isOrchestrationPresetSlot(slot) || typeof presetId !== 'string' || !isKnownPresetId(presetId)) {
      throw new InvalidOrchestrationSettingsError()
    }
    presets[slot] = presetId
  }
  return presets
}

const INVALID_MODELS_MESSAGE = 'models の枠またはモデル名が正しくありません'

function validateModels(value: unknown): OrchestrationModelSettings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new InvalidOrchestrationSettingsError(INVALID_MODELS_MESSAGE)
  const models: OrchestrationModelSettings = {}
  for (const [slot, model] of Object.entries(value)) {
    if (!isOrchestrationPresetSlot(slot) || !isValidModelName(model)) throw new InvalidOrchestrationSettingsError(INVALID_MODELS_MESSAGE)
    models[slot] = model
  }
  return models
}

/** 指定が無いときは models を付けない（models を知らない古いクライアントと同じ形を保つ） */
function withModels(presets: OrchestrationPresetSettings, models: OrchestrationModelSettings): OrchestrationSettings {
  return Object.keys(models).length === 0 ? { presets } : { presets, models }
}

export function createOrchestrationSettingsStore(home: string): OrchestrationSettingsStore {
  const filePath = path.join(home, SETTINGS_FILE)

  return {
    async get() {
      const raw = await fs.readFile(filePath, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined
        throw error
      })
      if (raw === undefined) return { presets: {} }
      try {
        // 手編集や古い版で壊れていても画面を止めない。読めない分は未設定として扱う
        const parsed = JSON.parse(raw) as { presets?: unknown; models?: unknown }
        const presets = validatePresets(parsed.presets ?? {}, () => true)
        // models は後から足した項目。壊れていても presets は生かす
        const models = (() => {
          try { return validateModels(parsed.models ?? {}) } catch { return {} }
        })()
        return withModels(presets, models)
      } catch {
        return { presets: {} }
      }
    },
    async set(presets, isKnownPresetId, models) {
      const validatedPresets = validatePresets(presets, isKnownPresetId)
      // models を送らない古いクライアントでも既存の指定を消さない
      const validatedModels = models === undefined ? (await this.get()).models ?? {} : validateModels(models)
      const settings = withModels(validatedPresets, validatedModels)
      await writeFileAtomic(filePath, JSON.stringify(settings))
      return settings
    },
  }
}

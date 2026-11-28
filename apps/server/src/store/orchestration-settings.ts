import fs from 'node:fs/promises'
import path from 'node:path'
import { isOrchestrationPresetSlot, type OrchestrationPresetSettings, type OrchestrationSettings } from '@soma-kanban/shared'
import { writeFileAtomic } from '../ai/context-store.js'

const SETTINGS_FILE = 'orchestration-settings.json'

export class InvalidOrchestrationSettingsError extends Error {
  constructor() {
    super('presets の枠または preset ID が正しくありません')
    this.name = 'InvalidOrchestrationSettingsError'
  }
}

export interface OrchestrationSettingsStore {
  get(): Promise<OrchestrationSettings>
  /** 未知の枠・存在しない preset ID は InvalidOrchestrationSettingsError。保存前に全件を検証する */
  set(presets: unknown, isKnownPresetId: (id: string) => boolean): Promise<OrchestrationSettings>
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
        const parsed = JSON.parse(raw) as { presets?: unknown }
        return { presets: validatePresets(parsed.presets ?? {}, () => true) }
      } catch {
        return { presets: {} }
      }
    },
    async set(presets, isKnownPresetId) {
      const settings: OrchestrationSettings = { presets: validatePresets(presets, isKnownPresetId) }
      await writeFileAtomic(filePath, JSON.stringify(settings))
      return settings
    },
  }
}

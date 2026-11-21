import type { Store } from '../store/index.js'

const DEFAULT_PRESETS = [
  { name: 'Claude Code', command: 'claude' },
  { name: 'Codex', command: 'codex' },
  { name: 'Gemini', command: 'gemini' },
] as const

/** プリセットが 1 件も無いときだけ初期データを入れる（ユーザーが消したものを復活させないため） */
export function seedDefaultPresets(store: Store): number {
  if (store.presets.list().length > 0) return 0
  for (const preset of DEFAULT_PRESETS) store.presets.create({ ...preset, args: [], env: {} })
  return DEFAULT_PRESETS.length
}

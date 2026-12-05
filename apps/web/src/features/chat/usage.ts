import type { TokenUsage } from '@soma-kanban/shared'

export const USAGE_UNKNOWN = '不明'

const THOUSAND = 1_000
const MILLION = 1_000_000

export function formatTokens(count: number): string {
  if (count < THOUSAND) return String(count)
  // 999,950 以上は「1000.0k」にならないよう M へ繰り上げる
  if (count < MILLION - 50) return `${(count / THOUSAND).toFixed(1)}k`
  return `${(count / MILLION).toFixed(1)}M`
}

export const usageTotal = (usage: TokenUsage): number =>
  usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheCreationTokens

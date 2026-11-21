import type { Session } from './models.js'

export type AggregateSessionStatus = 'none' | 'running' | 'waiting' | 'exited' | 'failed'

/**
 * 複数セッションを1つの状態に集約する（running > waiting > 終了系）。
 * starting は起動直後で出力待ちなので running 側に寄せる。
 * ルールは apps/web/src/lib/stores/sessions.svelte.ts の同名関数と揃えること。
 */
export function aggregateSessionStatus(sessions: readonly Session[]): AggregateSessionStatus {
  if (sessions.length === 0) return 'none'
  if (sessions.some((s) => s.status === 'running' || s.status === 'starting')) return 'running'
  if (sessions.some((s) => s.status === 'waiting')) return 'waiting'
  const hasFailure = sessions.some((s) => s.status === 'orphaned' || (s.status === 'exited' && s.exitCode !== 0))
  return hasFailure ? 'failed' : 'exited'
}

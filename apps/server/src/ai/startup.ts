import { basename } from 'node:path'
import type { AgentPreset, Project } from '@soma-kanban/shared'
import type { Store } from '../store/index.js'
import type { ContextStore } from './context-store.js'
import { generateOverview, getHeadSha, shouldRegenerate } from './overview.js'
import type { RunAgent } from './runner.js'

/** runner.ts が非対話実行できるコマンド名（A2）。runner と食い違ったら UnsupportedAgentError で失敗するだけなので安全側 */
const SUPPORTED_COMMANDS: readonly string[] = ['claude', 'codex', 'gemini']

export const STARTUP_FAILURE_MESSAGE = 'プロジェクト概要の自動生成に失敗しました'

export function pickSupportedPreset(presets: readonly AgentPreset[]): AgentPreset | undefined {
  return presets.find((preset) => SUPPORTED_COMMANDS.includes(basename(preset.command)))
}

export interface RefreshStaleOverviewsInput {
  store: Pick<Store, 'projects' | 'tasks' | 'presets'>
  contextStore: ContextStore
  runAgent: RunAgent
  resolveHeadSha?: (projectPath: string) => Promise<string | undefined>
  /** 詳細（パス・CLI の出力）を含めない固定文言だけを渡す */
  log?: (message: string) => void
}

/** A1: キャッシュ無し or HEAD 変化、かつ未完了タスクがあるプロジェクトだけ */
export async function selectStaleProjects(
  input: Pick<RefreshStaleOverviewsInput, 'store' | 'contextStore' | 'resolveHeadSha' | 'log'>,
): Promise<Project[]> {
  const { store, contextStore, resolveHeadSha = getHeadSha, log = console.warn } = input
  const stale: Project[] = []
  for (const project of store.projects.list()) {
    const hasOpenTask = store.tasks.list({ projectId: project.id }).some((task) => task.column !== 'done')
    if (!hasOpenTask) continue
    try {
      const headSha = await resolveHeadSha(project.path)
      if (shouldRegenerate(await contextStore.read(project.id), headSha)) stale.push(project)
    } catch {
      // 1 件の判定失敗（パスが消えた等）で他のプロジェクトを止めない
      log(STARTUP_FAILURE_MESSAGE)
    }
  }
  return stale
}

/** 直列で 1 つずつ。失敗しても次へ進み、例外は呼び出し元へ投げない */
export async function refreshStaleOverviews(input: RefreshStaleOverviewsInput): Promise<void> {
  const { store, contextStore, runAgent, resolveHeadSha, log = console.warn } = input
  const preset = pickSupportedPreset(store.presets.list())
  if (!preset) return
  const targets = await selectStaleProjects({ store, contextStore, resolveHeadSha, log })
  for (const project of targets) {
    try {
      await generateOverview({ runAgent, preset, project, contextStore, resolveHeadSha })
    } catch {
      log(STARTUP_FAILURE_MESSAGE)
    }
  }
}

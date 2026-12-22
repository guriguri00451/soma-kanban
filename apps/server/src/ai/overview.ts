import type { AgentPreset, AiProjectContext, Project } from '@soma-kanban/shared'
import { GitError } from '../git/index.js'
import { runGit } from '../git/exec.js'
import { MAX_OVERVIEW_LENGTH, type ContextStore } from './context-store.js'
import type { RunAgent } from './runner.js'

export const OVERVIEW_PROMPT = [
  'このリポジトリを読み取り専用で調べて、プロジェクト概要を日本語の Markdown で要約してください。',
  '含める項目: 構成、技術スタック、主要ディレクトリの役割、コーディング規約・開発ルール、テスト・確認の方法。',
  '推測で書かず、確認できた事実だけを簡潔に書くこと。前置きや締めの挨拶は不要で、概要の本文だけを出力すること。',
].join('\n')

export class EmptyOverviewError extends Error {
  constructor() {
    super('概要を生成できませんでした')
    this.name = 'EmptyOverviewError'
  }
}

/** git 管理外・コミット無しのプロジェクトでは HEAD が取れない。その場合は undefined（キャッシュ有無だけで判断する） */
export async function getHeadSha(projectPath: string): Promise<string | undefined> {
  try {
    return (await runGit(['rev-parse', 'HEAD'], projectPath)).trim() || undefined
  } catch (error) {
    if (error instanceof GitError) return undefined
    throw error
  }
}

/** 手編集済みは自動では再生成しない。キャッシュ無し、または HEAD が変わったときだけ true */
export function shouldRegenerate(context: AiProjectContext, headSha: string | undefined): boolean {
  if (context.edited) return false
  if (context.status === 'missing') return true
  return headSha !== undefined && headSha !== context.headSha
}

export type GenerateOverviewResult =
  | { kind: 'generated'; context: AiProjectContext }
  /** 生成不要（手編集済み、または HEAD が変わっていない） */
  | { kind: 'skipped'; context: AiProjectContext }
  /** 同じプロジェクトで生成中 */
  | { kind: 'busy'; context: AiProjectContext }

export interface GenerateOverviewInput {
  runAgent: RunAgent
  preset: AgentPreset
  project: Pick<Project, 'id' | 'path'>
  contextStore: ContextStore
  /** 手動の refresh 用。手編集済みでも HEAD が同じでも上書きする */
  force?: boolean
  resolveHeadSha?: (projectPath: string) => Promise<string | undefined>
}

export async function generateOverview(input: GenerateOverviewInput): Promise<GenerateOverviewResult> {
  const { runAgent, preset, project, contextStore, force = false, resolveHeadSha = getHeadSha } = input
  if (!contextStore.tryBeginGeneration(project.id)) {
    return { kind: 'busy', context: await contextStore.get(project.id) }
  }
  try {
    // 生成中フラグを立てた後に判定する。判定と開始の間に別の生成が割り込まないようにするため
    const headSha = await resolveHeadSha(project.path)
    const current = await contextStore.read(project.id)
    if (!force && !shouldRegenerate(current, headSha)) {
      return { kind: 'skipped', context: current }
    }
    const output = (await runAgent({ preset, cwd: project.path, prompt: OVERVIEW_PROMPT })).text.trim()
    if (output === '') throw new EmptyOverviewError()
    // 返す値は生成中フラグを下ろした後の状態にしたいので、saveGenerated の戻り値（read 相当）を使う
    const context = await contextStore.saveGenerated(project.id, output.slice(0, MAX_OVERVIEW_LENGTH), headSha)
    return { kind: 'generated', context }
  } finally {
    contextStore.endGeneration(project.id)
  }
}

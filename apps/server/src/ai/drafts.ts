import { isTaskDraft, type TaskDraft } from '@soma-kanban/shared'

export const MAX_DRAFTS = 10

export interface ParsedChatReply {
  reply: string
  drafts: TaskDraft[]
}

const FENCED_JSON = /```json[ \t]*\r?\n([\s\S]*?)```/gi
const TRAILING_DRAFTS_START = /\{\s*"drafts"/g

function extractDrafts(value: unknown): TaskDraft[] | undefined {
  if (typeof value !== 'object' || value === null || !('drafts' in value)) return undefined
  const { drafts } = value as { drafts: unknown }
  if (!Array.isArray(drafts)) return undefined
  // 余計なキーは捨てる。AI の出力をそのまま下流に流さない
  return drafts
    .filter(isTaskDraft)
    .slice(0, MAX_DRAFTS)
    .map(({ title, description, children }) =>
      children
        ? { title, description, children: children.map((child) => ({ title: child.title, description: child.description, role: child.role })) }
        : { title, description },
    )
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function lastMatch(raw: string, pattern: RegExp): RegExpExecArray | undefined {
  let last: RegExpExecArray | undefined
  for (const match of raw.matchAll(pattern)) last = match
  return last
}

/** 返答の最後の ```json ブロック（無ければ末尾の JSON）から drafts を取り出す。壊れていれば全文を reply にして drafts は空 */
export function parseChatReply(raw: string): ParsedChatReply {
  const fallback: ParsedChatReply = { reply: raw.trim(), drafts: [] }

  const fenced = lastMatch(raw, FENCED_JSON)
  if (fenced) {
    const drafts = extractDrafts(tryParse(fenced[1] ?? ''))
    if (!drafts) return fallback
    const reply = (raw.slice(0, fenced.index) + raw.slice(fenced.index + fenced[0].length)).trim()
    return { reply, drafts }
  }

  const trailing = lastMatch(raw, TRAILING_DRAFTS_START)
  if (trailing) {
    const drafts = extractDrafts(tryParse(raw.slice(trailing.index).trim()))
    if (drafts) return { reply: raw.slice(0, trailing.index).trim(), drafts }
  }
  return fallback
}

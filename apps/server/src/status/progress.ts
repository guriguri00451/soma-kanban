import { TASK_PROGRESS_MAX_LENGTH } from '@soma-kanban/shared'
import { lastMeaningfulLine, stripAnsi } from './ansi.js'

export const PROGRESS_MIN_INTERVAL_MS = 1000
const ELLIPSIS = '…'
const QUESTION_SEARCH_LINES = 20
// 双方向制御文字・ゼロ幅文字も空白にする。一行表示で文字列の見た目と中身をずらして偽装できてしまう
const CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g
// ダイアログの枠線（│ ╭ ─ など）。質問文の前後に付くので落とす
const BOX_CHARS = /^[\s│┃┆┊|╭╮╰╯─━┌┐└┘]+|[\s│┃┆┊|╭╮╰╯─━┌┐└┘]+$/g
const QUESTION_END = /[?？]$/
// 選択肢の先頭の `❯` / `>` は「いま選ばれている項目」の印
const OPTION_LINE = /^[❯>›]?\s*\d+\.\s/
const YES_OPTION_LINE = /^[❯>›]?\s*1\.\s*Yes\b/
const SECOND_OPTION_LINE = /^[❯>›]?\s*2\.\s/
// 選択肢の下の操作ヒント（"Esc to cancel · Tab to amend" など）。出力の続きと区別するため、短くて操作語を含む行だけ許す
const HINT_LINE = /^.{1,80}$/
const HINT_KEYWORD = /\b(esc|tab|enter|ctrl|shift|cancel|select|navigate|confirm)\b|[↑↓]/i
const MAX_LINES_AFTER_QUESTION = 8

/** 制御文字を空白にして畳み、最大長に切る。画面の一行表示にそのまま出せる形にする */
export function sanitizeProgressLine(text: string): string {
  const clean = stripAnsi(text).replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim()
  if (clean.length <= TASK_PROGRESS_MAX_LENGTH) return clean
  // shared の型ガードは UTF-16 長で判定する。切り口がサロゲートペアの途中なら1つ戻して壊れた文字を避ける
  let end = TASK_PROGRESS_MAX_LENGTH - ELLIPSIS.length
  const lastCode = clean.charCodeAt(end - 1)
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1
  return clean.slice(0, end) + ELLIPSIS
}

/** 実行中の一行。末尾の意味のある行をそのまま使う（LLM は呼ばない） */
export function runningProgressLine(tail: string): string {
  return sanitizeProgressLine(lastMeaningfulLine(tail))
}

/**
 * 許可待ちの一行。ダイアログは質問文の下に選択肢と操作ヒントが並ぶので、末尾行だと
 * 「Esc to cancel」のような何を待っているか分からない行になる。末尾から質問文（?で終わる行）を探す。
 */
export function waitingProgressLine(tail: string): string {
  const lines = dialogLines(tail)
  const question = lines.slice(-QUESTION_SEARCH_LINES).findLast((line) => QUESTION_END.test(line))
  return sanitizeProgressLine(question ?? lastMeaningfulLine(tail))
}

const dialogLines = (tail: string): string[] =>
  stripAnsi(tail).split(/[\r\n]+/).map((line) => line.replace(BOX_CHARS, '').trim()).filter((line) => line !== '')

/**
 * 末尾が許可ダイアログか。「?で終わる一行」だけでは、返答文やツール出力に混ざった同じ形の文と区別できない。
 * なので最後の質問行の直後に「1. Yes」から始まる番号付き選択肢が続き、その下が選択肢か操作ヒントだけのときに限る。
 * 少しでも外れたら false（承認ボタンを出さない側に倒す）。
 */
export function isPermissionDialog(tail: string): boolean {
  const lines = dialogLines(tail)
  const questionIndex = lines.findLastIndex((line) => QUESTION_END.test(line))
  if (questionIndex < 0) return false
  const after = lines.slice(questionIndex + 1)
  if (after.length > MAX_LINES_AFTER_QUESTION || !YES_OPTION_LINE.test(after[0] ?? '')) return false
  if (!after.some((line) => SECOND_OPTION_LINE.test(line))) return false
  return after.every((line) => OPTION_LINE.test(line) || (HINT_LINE.test(line) && HINT_KEYWORD.test(line)))
}

/** 画面へ流す一行と、その出どころ・許可ダイアログかどうか */
export interface ProgressUpdate {
  line: string
  sessionId?: string
  permission?: boolean
}

const isSameUpdate = (a: ProgressUpdate | undefined, b: ProgressUpdate): boolean =>
  a !== undefined && a.line === b.line && a.sessionId === b.sessionId && (a.permission === true) === (b.permission === true)

interface ThrottleState {
  lastSent?: ProgressUpdate
  lastSentAt: number
  pending?: ProgressUpdate
  timer?: ReturnType<typeof setTimeout>
}

/** タスクごとに「変化したときだけ・1秒に1回まで」流す。間引いた最新値は最後に1回送る */
export class ProgressThrottle {
  private readonly states = new Map<string, ThrottleState>()

  constructor(
    private readonly emit: (taskId: string, update: ProgressUpdate) => void,
    private readonly minIntervalMs = PROGRESS_MIN_INTERVAL_MS,
  ) {}

  push(taskId: string, update: ProgressUpdate): void {
    const state = this.states.get(taskId) ?? { lastSentAt: -Infinity }
    this.states.set(taskId, state)
    if (isSameUpdate(state.lastSent, update)) {
      // 送信待ちの値が元の値へ戻ったなら、送るものは無い
      this.cancelPending(state)
      return
    }
    const wait = state.lastSentAt + this.minIntervalMs - Date.now()
    // 許可ダイアログではなくなった合図は間引かない。古い permission:true を画面に残すと、別の入力欄へ承認キーを送りうる
    const isPermissionRevoked = state.lastSent?.permission === true && update.permission !== true
    if (wait <= 0 || isPermissionRevoked) {
      this.send(taskId, state, update)
      return
    }
    state.pending = update
    if (state.timer) return
    state.timer = setTimeout(() => {
      state.timer = undefined
      const pending = state.pending
      state.pending = undefined
      if (pending !== undefined && !isSameUpdate(state.lastSent, pending)) this.send(taskId, state, pending)
    }, wait)
  }

  /** 終了の合図は間引かない。空を流した後は状態も捨てる */
  clear(taskId: string): void {
    const state = this.states.get(taskId)
    if (!state) return
    this.cancelPending(state)
    this.states.delete(taskId)
    if (state.lastSent !== undefined && state.lastSent.line !== '') this.emit(taskId, { line: '' })
  }

  dispose(): void {
    for (const state of this.states.values()) clearTimeout(state.timer)
    this.states.clear()
  }

  private send(taskId: string, state: ThrottleState, update: ProgressUpdate): void {
    this.cancelPending(state)
    state.lastSent = update
    state.lastSentAt = Date.now()
    this.emit(taskId, update)
  }

  private cancelPending(state: ThrottleState): void {
    clearTimeout(state.timer)
    state.timer = undefined
    state.pending = undefined
  }
}

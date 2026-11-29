import type { AgentPreset } from '@soma-kanban/shared'

export type ApprovalAction = 'approve' | 'deny'

/** 承認ボタンが PTY へ送る 1 文字。Enter（\r）は絶対に含めない */
export interface ApprovalKeys {
  approve: string
  deny: string
}

interface ApprovalRule {
  /** プリセットの command（パスは除いた実行ファイル名）がこれに一致するものだけを対象にする */
  executable: string
  /** null = 承認ボタンを出さず「詳細を開く」だけにする */
  keys: ApprovalKeys | null
  /** 許可待ちの一行がこれに一致するときだけボタンを出す（質問文が許可ダイアログのものだと確認できたとき） */
  questionPattern: RegExp | null
  /** その 1 文字が効く根拠、または出さない理由。テーブルを変えるときはここも更新する */
  evidence: string
}

const ESC = '\x1b'

/**
 * 末尾の `\r` は、ダイアログの「いま選ばれている項目」を確定してしまう（既定項目が Yes とは限らない）。
 * なので項目を直接指す 1 文字だけを送る。確証が持てないプリセットは keys を null にして、ボタンを出さない。
 */
export const APPROVAL_RULES: readonly ApprovalRule[] = [
  {
    executable: 'claude',
    // 許可ダイアログの質問は "Do you want to proceed?" / "Do you want to make this edit to X?" など。
    // 計画の承認（"Would you like to proceed?"）や AskUserQuestion は 1 番目が「承認」とは限らないので対象外
    questionPattern: /^Do you want to .+[?？]$/i,
    keys: { approve: '1', deny: ESC },
    evidence:
      'Claude Code 2.1.332 の Select は数字キー N で N 番目の項目を Enter なしで確定し、許可ダイアログの 1 番目は Yes。Esc は select:cancel（拒否）',
  },
  {
    executable: 'codex',
    questionPattern: null,
    keys: null,
    evidence: 'このリポジトリでは承認キーを実機で確認できていないため、ボタンを出さない',
  },
  {
    executable: 'gemini',
    questionPattern: null,
    keys: null,
    evidence: '数字キーで即確定されるか未確認（既定項目の確定に Enter が要る可能性）のため、ボタンを出さない',
  },
]

const executableOf = (command: string): string => command.split(/[\\/]/).pop()?.replace(/\.(exe|cmd)$/i, '') ?? ''

/** 承認ボタンを出してよいときだけキーを返す。プリセット不明・未確認のプリセット・許可ダイアログと確認できない一行は null */
export function resolveApprovalKeys(preset: Pick<AgentPreset, 'command'> | undefined, progressLine: string): ApprovalKeys | null {
  if (!preset) return null
  const rule = APPROVAL_RULES.find((entry) => entry.executable === executableOf(preset.command))
  if (!rule?.keys || !rule.questionPattern) return null
  return rule.questionPattern.test(progressLine.trim()) ? rule.keys : null
}

/** 送る内容は必ず 1 文字。テーブルの書き間違い（`1\r` など）をここで止める */
export function approvalInput(keys: ApprovalKeys, action: ApprovalAction): string {
  const input = keys[action]
  if (input.length !== 1) throw new Error(`承認の入力は 1 文字だけです: ${action}`)
  return input
}

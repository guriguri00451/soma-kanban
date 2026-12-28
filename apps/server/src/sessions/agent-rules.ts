import fs from 'node:fs'
import path from 'node:path'
import type { Task } from '@soma-kanban/shared'

export const AGENT_RULES_FILE = 'agent-rules.md'
/** 起動引数として渡すので、OS の引数長の上限より十分小さく抑える */
export const MAX_AGENT_RULES_CHARS = 20_000

export const DEFAULT_AGENT_RULES = `# soma-kanban から起動されたセッションのルール

全体ルールや Skill の指示とぶつかるときは、このルールを優先する。「子タスクは除く」とある項目は、子タスクのセッションには適用しない。

## 進め方
- 情報が足りないときは、推測で進めず、質問して止まる。
- 終わる前に、プロジェクトの確認コマンド（CLAUDE.md などに書かれたテスト・型チェック・ビルド）を実行する。
- 見た目や動きが変わったら、確認用の画像か動画を \`$SOMA_REVIEW_DIR\` の直下に保存する（png / jpg / gif / webp / mp4 / webm / mov、1 ファイル 200MB まで）。動きの変化は動画にする。撮れないときは、理由を報告に書く。

## コミット・push・PR
- 作業が終わったらコミットする（調査だけの子タスクは除く）。コミットが無いと、人間が完了処理で PR を作れない。
- 今のブランチが \`task/\` で始まるときだけ、確認なしで push する（子タスクは除く）。それ以外のブランチには push しない。
- push 済みのコミットは書き換えない（amend・rebase・force push をしない）。完了処理の push が失敗するため。
- PR は作らない。人間が Review で確認した後に、kanban の完了処理で作る。

## Orca のワーカー
- 使ってよい（子タスクは除く）。ただし、成果は自分の作業フォルダに取り込み、確認用の画像や動画も自分で保存する。
- 全ワーカーの終了を確かめてから、完了を報告する。

## 報告
- 最後に「変えたこと」「確認結果」「人間に見てほしい点」を短くまとめる。
- 差し戻されたら、指摘された点だけを直し、画像や動画を撮り直して、何を変えたかを報告する。
`

// 親子機能の前提（同時起動数の上限・統合ブランチへの集約）を守る制約なので、編集できるファイルには置かない
const childRules = (role: string, work: string): string => [
  `# このセッションは子タスク（${role}）`,
  '親タスクから起動された。以下は、後に続くルールや全体ルールより優先する。',
  `- ${work}`,
  '- push は禁止（`task/` ブランチでも）。PR も作らない。',
  '- Orca のオーケストレーションやワーカーは使用禁止。',
].join('\n')
const SESSION_KIND_RULES: Readonly<Record<'single' | 'worker' | 'investigator', string>> = {
  single: '# このセッションは単体タスク（子タスクではない）',
  worker: childRules('worker', '作業が終わったらコミットする。統合は親が行う。'),
  investigator: childRules('investigator', '調査と報告だけを行う。ファイルの変更もコミットも禁止。'),
}

/** 編集の元になるファイルを置く。人間が編集・空にしたファイルは上書きしない */
export function seedAgentRules(home: string): void {
  try {
    fs.writeFileSync(path.join(home, AGENT_RULES_FILE), DEFAULT_AGENT_RULES, { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return
    // 置けなくても内蔵の初期版で動くので、サーバの起動は止めない
    console.warn(`[agent-rules] could not create ${AGENT_RULES_FILE}: ${errorCode(error)}`)
  }
}

/** 起動のたびに読むので、編集はサーバを再起動しなくても次のセッションから効く */
function readAgentRules(home: string): string {
  let rules: string
  try {
    rules = fs.readFileSync(path.join(home, AGENT_RULES_FILE), 'utf8')
  } catch (error) {
    const code = errorCode(error)
    if (code !== 'ENOENT') console.warn(`[agent-rules] could not read ${AGENT_RULES_FILE}, using the default: ${code}`)
    return DEFAULT_AGENT_RULES.trim()
  }
  // 途中で切ると意味が変わりうるので、削らずに初期版へ戻す。NUL は起動引数に入れられない
  if (rules.length > MAX_AGENT_RULES_CHARS || rules.includes('\0')) {
    console.warn(`[agent-rules] ${AGENT_RULES_FILE} is too long or contains NUL, using the default`)
    return DEFAULT_AGENT_RULES.trim()
  }
  return rules.trim()
}

/**
 * システムプロンプトに足す文。何も足さないときは undefined。親は専用のルール（coordinator-prompt.ts）で動くので渡さない。
 * 種類は先頭で言い切る。後ろに例外として足すと、共通ルールの「task/ なら push する」の方に従われることがあったため
 */
export function buildAgentRules(home: string, role: Task['role']): string | undefined {
  if (role === 'coordinator') return undefined
  const rules = readAgentRules(home)
  if (rules === '') return role === undefined ? undefined : SESSION_KIND_RULES[role]
  return `${SESSION_KIND_RULES[role ?? 'single']}\n\n${rules}`
}

function errorCode(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? 'unknown'
}

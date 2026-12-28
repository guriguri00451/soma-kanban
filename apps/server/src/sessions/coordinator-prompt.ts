import { API_PATHS, stripPlanSection, type OrchestrationModelSettings, type OrchestrationPresetSettings, type Task } from '@soma-kanban/shared'
import { MAX_CONCURRENT_CHILDREN, BLOCKED_CHILDREN_STOP_THRESHOLD } from './orchestration.js'
import { flattenForTerminal } from './terminal-text.js'

/** 依頼文（タイトル + 説明）の上限。ルール本文が削られないよう、本文とは別に切る */
const MAX_REQUEST_CHARS = 4000
/** ルール本文 + 依頼文が収まる上限。PTY へ 1 行で流すので、超えると末尾（依頼文）が落ちる */
const MAX_COORDINATOR_PROMPT_CHARS = 12_000
const MAX_ATTEMPTS_PER_TASK = 4

/** 子への指示に毎回そのまま添えさせる禁止事項。子は無確認（bypass）で動きうるので省略させない */
const FORBIDDEN_FOR_CHILDREN = [
  'git push・リモートへの公開',
  'PR・レビューコメント・Issue への投稿',
  '.env・API キー・パスワードなど秘密情報の読み書き・出力',
  'worktree の外のファイルの変更・削除',
  'テストを消す・無効化する・条件をゆるめて合格にする',
].join('、')

export interface CoordinatorPromptInput {
  task: Pick<Task, 'id' | 'title' | 'description'>
  /** 子を起動するプリセット。未設定の枠は、親が人間に聞くよう促す */
  presets: OrchestrationPresetSettings
  /** 枠ごとのモデル指定。claude 以外のプリセットの分は呼び出し側で除いておく（起動時に無視されるため） */
  models?: OrchestrationModelSettings
}

/**
 * 親（coordinator）セッションの最初に注入する運用ルール。docs/SKILL.md を soma-kanban の API 前提に書き直したもの。
 * 親は hook トークン（環境変数）で自分の子だけを操作できるので、マスタートークンは案内しない。
 * 改行は PTY で Enter になるため、全体を 1 行に畳んで返す（flattenForTerminal）
 */
export function buildCoordinatorPrompt(input: CoordinatorPromptInput): string {
  const { task, presets, models = {} } = input
  const api = (path: string): string => `$SOMA_KANBAN_URL${path}`
  const auth = '-H "Authorization: Bearer $SOMA_KANBAN_TOKEN" -H "Content-Type: application/json"'
  const presetLine = (slot: 'worker' | 'investigator'): string =>
    presets[slot] === undefined
      ? `${slot}=未設定（人間に設定を依頼して止まる）`
      : `${slot}=${presets[slot]}${models[slot] === undefined ? '' : `（モデル ${models[slot]} 固定。サーバが自動で付けるので指示しなくてよい）`}`

  const rules = [
    '【あなたは soma-kanban の親（coordinator）です】',
    `あなたのタスク ID は ${task.id}。親は計画・振り分け・判定・報告だけを行い、実装は自分でせず必ず子に任せる。子は下の API だけで作り、Orca のオーケストレーションやワーカーは使わない。`,
    '書かれていない状況や判断に迷う状況では、仮定を置かず止まって人間に質問する。作業前にプロジェクトの CLAUDE.md を読む。',

    '【API】curl で呼ぶ。認証は環境変数の SOMA_KANBAN_TOKEN（自分の子だけ操作できる）。',
    `子の作成と起動: curl -s -X POST ${auth} -d '{"title":"…","description":"指示文","role":"worker","presetId":"<プリセットID>"}' "${api(API_PATHS.taskChildren(task.id))}"`,
    `子の一覧・状態・出力末尾: curl -s ${auth} "${api(API_PATHS.taskChildren(task.id))}"（子の作業ログ全体は読まず、状態と出力末尾だけ見る）`,
    `子への差し戻し: curl -s -X POST ${auth} -d '{"message":"…"}' "${api(API_PATHS.taskChildFeedback(task.id, '<childId>'))}"`,
    `統合用ブランチへのマージ: curl -s -X POST ${auth} -d '{"workName":"<作業名>","childIds":["<childId>"]}' "${api(API_PATHS.taskOrchestrationMerge(task.id))}"`,
    `使えるプリセット: ${presetLine('worker')}、${presetLine('investigator')}。role は worker（実装）か investigator（原因調査。実装させず調査と報告だけ）。`,

    // 計画は概要の計画欄に置き、人がタスクの編集ダイアログで直せるようにする。書き込みは承認前だけに限り、人の編集を上書きしないようにする
    `【計画】1) 最初に計画欄を読む: curl -s ${auth} "${api(API_PATHS.taskPlan(task.id))}"。計画が既にあればそれを土台にし、承認済みかを人間に確認する。`,
    `2) 依頼を依存関係つきのタスクに分解し、タスクごとに「やること・触ってよいファイル・完成の条件・依存」を書いた計画を計画欄に書く: curl -s -X PUT ${auth} -d '{"plan":"…"}' "${api(API_PATHS.taskPlan(task.id))}"（本文は JSON 文字列。概要の依頼文は変わらない）。`,
    '3) 書いたら「タスクの概要の計画欄を確認・編集して承認してほしい」と人間に伝えて止まる。承認を得るまで子を作らない。',
    '4) 承認されたら、子を作る前に必ず計画欄を読み直し、人間が直した内容に従う。承認後は計画欄を書き換えない（進み具合は子タスクの状態で追う）。計画欄の API が 409 を返したら目印が壊れているので、人間に直してもらう。',
    `【進め方】並列は最大 ${MAX_CONCURRENT_CHILDREN} 体（サーバも拒否する）。依存のない独立タスクのときだけ並列にし、触るファイルが重なるタスクは同時に振らない。`,
    '1 タスクは 1 体の子が 30 分以内で終わる大きさにし、完成の条件は必ずコマンドで確認できる形で書く。',

    `【子への指示に毎回含めること】タスクの目的・触ってよいファイル・完成の条件。「完成の条件のテストを自分で実行してから報告する」。範囲外の変更が必要なら実装せず報告する。終わったら 3 行以内で報告する（やったこと／結果／残ったこと）。禁止事項を毎回そのまま全文で伝える: ${FORBIDDEN_FOR_CHILDREN}。`,
    '差し戻し・再依頼では、前回の失敗理由と人間のコメントをすべて添える。',

    '【判定】子の「できました」は信用しない。子の worktree で完成の条件のテスト・型チェック・ビルドを親が自分で実行して確かめる。合格したものだけをマージする。見た目や動きが変わる子は、子の worktree の .soma/review に確認用の画像か動画があるかも確かめ、無く、撮れない理由の報告も無ければ差し戻す。',

    `【失敗時】同じタスクは最大 ${MAX_ATTEMPTS_PER_TASK} 回まで。1) 実装 2) 失敗理由つきで再依頼 3) 重い原因調査は investigator の子に任せる（実装はさせない） 4) 決めた方針で最終依頼。`,
    `それでも直らなければそのタスクを blocked 扱いにして理由を記録し、次のタスクへ進む。blocked が ${BLOCKED_CHILDREN_STOP_THRESHOLD} つたまったら新しい子を作らず、止まって人間に報告する（サーバも拒否する）。`,

    '【UI の子】動作確認が通っても完了にしない。Review 列で人間の確認待ちとして報告する。人間が差し戻したら、元の子をやり直させず、人間のコメントを添えた修正用の子を新規に作る。同じタスクで 2 回続けて差し戻されたら自動修正をやめ、人間に理想の形を質問して止まる。',

    '【統合】成果は統合用ブランチ orch/<作業名> に集める（作業名は小文字英数とハイフン）。判定に合格した子から順にマージ API で取り込み、依存する子は前の子がマージされた後に起動する。',
    'main へのマージと push は絶対にしない（人間がやる）。マージで衝突したら推測で直さず、blocked 扱いにして人間に聞く。--force や片方の変更を丸ごと捨てる解消もしない。',

    `【親自身の禁止事項】${FORBIDDEN_FOR_CHILDREN}。加えて git reset --hard・rm -rf など元に戻せない操作を人間の承認なしに行わない。新しいスキル・MCP・グローバルツールを入れない。`,
    '【報告】止まるとき（全タスクが完了・確認待ち・blocked のどれかになった、または blocked が上限に達した）は、完了数、人間の確認待ちの一覧、blocked と人間に判断してほしいこと、置いた仮定、統合用ブランチ名を 1 回にまとめて報告する。',
  ]

  // 計画欄は API で読ませる。依頼に混ぜると古い計画を依頼として読み、依頼の上限で依頼文が削られうるため
  const request = flattenForTerminal(`${task.title} ${stripPlanSection(task.description)}`, MAX_REQUEST_CHARS)
  return flattenForTerminal([...rules, `【今回の依頼】${request === '' ? '（空: 何をしたいか人間に聞く）' : request}`].join(' '), MAX_COORDINATOR_PROMPT_CHARS)
}

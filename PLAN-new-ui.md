# PLAN: 新 UI（v2）

元: [docs/mock/new-ui.html](docs/mock/new-ui.html) / [docs/flow-review-feedback.md](docs/flow-review-feedback.md)（B の「決定」）

- 統合用ブランチ: `orch/new-ui`（`orch/v1` から作る）。ワーカーは Sonnet（`--agent claude --model claude-sonnet-5-5`）、同時に最大3体
- 全タスク共通の完成条件: `rm -rf packages/shared/dist && npm run typecheck && npm test && npm run build` が通る
- Opus の最終レビュー対象: N-003（git の merge・push）

## 決まっていること（人間と合意 2026-12-06）
- **画面は3列。左ほど抽象的で、右ほど具体的**
  - 左: プロジェクトの縦タブ（「すべて」＋各プロジェクト。色の点・未読の数）。プロジェクトはここだけで選ぶ
  - 中: プロジェクト。タブで「タスク一覧」と「相談 AI」を切り替える。「すべて」では相談 AI は選べない（プロジェクトを選ぶよう案内する）
  - 右: 選んだタスクの中身。タスクの状態に合ったもの（承認 / 進捗 / レビュー / 完了処理）を出す。未選択なら案内文
- **新 UI に一本化**: Flow（Compose / Run / Review / Done の画面）、カンバンのボード（ドラッグ）、バトル表示、横の作業パネルは削除する。ターミナルと赤ペンは右のタスク画面に組み込む
- サーバも含めて作る: 相談 AI の履歴の保存・トークン使用量・リセット、完了処理の merge / PR 切り替え
- 色・余白は `tokens.css` の変数だけを使う。外部の読み込みはしない（CLAUDE.md）

## 置いた仮定（承認時に確認してほしい）
1. **タスクの状態**（一覧のグループ）は列とセッションから作る: 一覧は 許可待ち・レビュー待ち・実行中・未着手・完了 の順に並べる。判定の優先順位は done 列 > 許可ダイアログ（progress の permission）> review 列 > todo/in_progress で `waiting` のセッション（許可待ち）> in_progress 列 > 未着手（2026-12-06 訂正: サーバは入力待ちで列を review に移すため）。完了は既定で畳む
2. **差し戻し**は今の動き（T-017）のまま: 文章と赤ペンを実行 AI へ送り、タスクは「実行中」に戻る。差し戻しの欄には、そのタスクに送った指示の履歴を出す
3. **相談 AI の履歴**はサーバが持つ（プロジェクトごと・SQLite）。画面は新しい発言だけを送る。件数が `MAX_MESSAGES`（50）に達したら送信を断り、「リセットしてください」と出す（安全装置として残す決定に合わせる）
4. **トークン使用量**は `claude -p --output-format json` の `usage` から取る（入力＋出力＋キャッシュ読み書きの合計を1回分とする）。CLI が usage を返さないときは「不明」と出す
5. **merge モード**（2026-12-06 人間の決定で変更）は、タスクのブランチを base へ `--no-ff` 相当でマージして push する。マージコミットは `merge-tree` + `commit-tree` で作り、hook は動かさない。base がどこかの作業ツリーで使われている場合はリモートだけを更新し、ローカルには触れず「pull が必要」と表示する。ローカルとリモートの base が不一致・衝突のときは何もせず理由を返す（rebase や force はしない）
6. **「AI のまとめ」欄**（モックのレビュー待ち）は、今は元になるデータが無い。今回は欄を出さない。実行用ハーネス（feedback の D）を入れるときに足す
7. 既存のタスクの初期プロンプトを相談 AI で深める機能（feedback の「未決」）は今回やらない。初期プロンプトは右のタスク画面で手で直す

## 進め方
（2026-12-06 追加: N-012d は N-012b の後。N-020 は N-012d の後）

N-001（契約）→ サーバ（N-002 → N-003。どちらも `migrations.ts` を触るので順番に）と web（N-010 → N-011 / N-012a / N-013 を並行 → N-012b → N-012c）→ N-020（片付け）→ N-021（E2E）

web の dev モック（`?mock`）は、各タスクが `apps/web/src/dev/mock-<領域>.ts` を新しく作り、`mock-api.ts` には登録の1行だけを足す（v1 で `mock-api.ts` の衝突が多かったため）

## タスク

### N-001 shared の契約
- 種類: logic
- やること: `packages/shared` に次を足す。型・パス・検証関数とテスト
  - 相談チャットの履歴: `ProjectChatEntry { id, role, content, drafts?: TaskDraft[], usage?: TokenUsage, createdAt }`、`TokenUsage { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens }`。`GET /api/projects/:id/chat`（`{ entries, totalTokens }`）、`POST /api/projects/:id/chat`（`{ presetId, content }` → 追加された user と assistant の2件＋`totalTokens`）、`DELETE /api/projects/:id/chat`（リセット。タスクは消さない）
  - 完了処理のモード: `FinishMode = 'pr' | 'merge'`。`Project.finishMode`（既定 `pr`）、`PATCH /api/projects/:id`（`{ finishMode }`）。`FinishPreview.mode`、`FinishResponse` は `{ mode: 'pr', prUrl } | { mode: 'merge', mergedSha, baseBranch }`
  - 既存の `POST projectTaskChat`（messages 一式を送る形）は N-002 で置き換えるまで残す
- 触ってよいファイル: `packages/shared/src/**`
- 完成の条件: 共通の条件。追加した検証関数の単体テストがある
- 依存: なし

### N-002 サーバ: 相談 AI の履歴・使用量・リセット
- 種類: logic
- やること:
  - migration で `project_chat_entries` テーブルを足す。プロジェクト削除で一緒に消す
  - `ai/runner.ts` を `--output-format json` にし、`result`（本文）と `usage` を返す。`buildArgs` の読み取り専用の指定は変えない。実機の `claude -p --help` と短い実行で JSON の形を確かめ、その形をテストに固定する
  - N-001 の GET / POST / DELETE を実装。POST は保存済みの履歴＋新しい発言でプロンプトを作り、user と assistant の2件を保存して返す。同じプロジェクトの並走は今と同じく 409。`MAX_MESSAGES` に達したら 400（「会話が長くなりました。リセットしてください」）
  - 古い `projectTaskChat` ルートを削除（web は N-013 で切り替える。N-013 の方が先にマージされる場合は残す。指示役が順番を見て指示する）
- 触ってよいファイル: `apps/server/src/ai/**`、`apps/server/src/store/**`、`apps/server/src/http/routes/ai.ts`（＋テスト）、`apps/server/src/services.ts` の最小限
- 完成の条件: 共通の条件。server のテストを3回連続で失敗0
- 依存: N-001

### N-003 サーバ: 完了処理の merge / PR 切り替え（Opus レビュー対象）
- 種類: logic
- やること: migration で projects に `finish_mode` を足す（既定 `pr`）。`PATCH /api/projects/:id` で変えられるようにする。`git/finish.ts` に merge モードを足す（仮定5）。preview は mode と、merge できない理由（`blockedReason`）を返す。push 失敗・衝突のときはローカルの base を元に戻し、固定文言のエラーにする
- 触ってよいファイル: `apps/server/src/git/finish.ts`、`apps/server/src/store/**`、`apps/server/src/http/routes/finish.ts`・`projects.ts`（＋テスト）
- 完成の条件: 共通の条件。一時ディレクトリの bare リポジトリを remote にした結合テストで、merge 成功・衝突・base を他の worktree が使用中、の3つを確認する
- 依存: N-001、N-002（`migrations.ts` が重なるため）

### N-004 サーバ: タスク削除の順序（2026-12-06 人間の決定で追加。Opus レビュー対象: データ削除）
- 種類: logic
- やること: `DELETE /api/tasks/:id` は、実行中のセッションを止めてから worktree を消す。未コミットの変更がある場合は、今と同じく何も止めず何も消さずに拒否する
- 触ってよいファイル: `apps/server/src/http/routes/tasks.ts`・`apps/server/src/git/worktree.ts`・`apps/server/src/sessions/**` の最小限（＋テスト）
- 完成の条件: 共通の条件。順序・未コミット時の拒否・停止に失敗した場合（worktree を消さない）のテスト。server のテストを3回連続で失敗0
- 依存: なし
- 状態: completed

### N-005 サーバ: worktree 整理が未追跡ファイルを消す問題（2026-12-06 人間の決定で追加。Opus レビュー対象: データ削除）
- 種類: logic
- やること: `POST /api/worktrees/cleanup` と孤児 worktree の掃除でも、`git worktree remove` の前に、タスク削除と同じ未コミット・未追跡の確認（`assertClean`）を通す。`status.showUntrackedFiles=no` の設定でも未追跡ファイルを検出する
- 触ってよいファイル: `apps/server/src/http/routes/tasks.ts`、`apps/server/src/git/worktree.ts`（＋テスト）
- 完成の条件: 共通の条件。showUntrackedFiles=no の使い捨てリポジトリで、未追跡ファイルのある worktree が整理・孤児掃除のどちらでも消えず skipped に理由つきで入るテスト。server のテストを3回連続で失敗0
- 依存: N-004
- 状態: dispatched

### N-010 web: 3列の土台と画面遷移
- 種類: ui
- やること: `App.svelte` を3列（左: プロジェクトの縦タブ / 中: プロジェクト / 右: タスク）に作り直す。URL ハッシュ `#/p/<projectId|all>/<tasks|chat>[/t/<taskId>]` と状態を同期する純粋関数（`features/shell/nav.ts`）とテスト。中と右は、この後のタスクが差し込む空の部品（`ProjectPane.svelte` のタブ、`TaskPane.svelte`）を置く。ヘッダー（設定・通知センター・テーマ）は上に残す。通知のクリックで、そのタスクのプロジェクトとタスクを開く。**App から Flow・Board・Battle・横パネルの描画を外す**（ファイルの削除は N-020）
- 触ってよいファイル: `apps/web/src/App.svelte`、`apps/web/src/App*.test.ts`、`apps/web/src/features/shell/**`（新規）、`apps/web/src/dev/mock-shell.ts`（新規）と `mock-api.ts` の登録1行
- 完成の条件: 共通の条件。nav の単体テストと、App のテスト（タブを選ぶと URL が変わる・戻ると復元する・通知でタスクが開く）
- 見た目の条件: `http://localhost:5173/?mock` を 1280px と 1920px で。3列が並び、どの列もはみ出さない
- 依存: なし（N-001 と並行でよい）

### N-011 web: タスク一覧（中のタブ1）
- 種類: ui
- やること: タスクの状態を作る純粋関数（仮定1、`features/tasks/task-status.ts`）とテスト。状態ごとのグループ（件数・畳み）、行（状態のピル・タイトル・右端の一言＝許可待ちのコマンド / 成果物の数 / いまの作業 / PR やマージの結果）。親子タスクは親の下に字下げ。行を選ぶと右に開く（選択中の強調）。「すべて展開 / 畳む」は無し（行は選ぶだけになったため）。一覧の上に「＋新規タスク」（今の `NewTaskDialog` を流用）
- 触ってよいファイル: `apps/web/src/features/tasks/**`（新規）、`ProjectPane.svelte` の一覧タブの差し込み、`apps/web/src/dev/mock-tasks.ts`（新規）
- 完成の条件: 共通の条件。状態関数のテスト（境界: セッション無し・`orphaned`・複数セッション）、一覧のテスト（グループ分け・選択でコールバック）
- 見た目の条件: `?mock` を 1280px。5つの状態がそろったモックデータで確認
- 依存: N-010

### N-012a web: タスク画面の枠＋未着手・実行中・許可待ち
- 種類: ui
- やること: `TaskPane.svelte` に、見出し（タイトル・状態・ブランチ）と、状態ごとの中身を出す。未着手: 初期プロンプトの表示・編集（`EditTaskDialog` の中身を流用）・「実行」。実行中: 「いま」の一行（progress ストア）・ログ・「ターミナルを開く」で `TerminalPane` を右の画面内に出す。許可待ち: コマンドと「許可して続ける / 拒否」（`flow/run/approval.ts` を `features/task/` に移して使う）。添付画像の表示
- 触ってよいファイル: `apps/web/src/features/task/**`（新規）、`flow/run/approval.ts`（移動）、`apps/web/src/dev/mock-task.ts`（新規）
- 完成の条件: 共通の条件。承認ボタンが送るキーのテスト（移した既存テストを流用）、状態ごとに出る中身のテスト
- 見た目の条件: `?mock#/p/<id>/tasks/t/<許可待ちのタスク>` と実行中のタスクを 1280px で
- 依存: N-010、N-011（状態判定の関数を使う）

### N-012b web: レビュー待ち（成果物・赤ペン・差し戻し）
- 種類: ui
- やること: 成果物（画像・動画のサムネイル→クリックで `MediaViewer` / `Annotator` の赤ペン）、「OK（完了処理へ）」、「差し戻し」で開く欄（そのタスクに送った指示の履歴＋入力欄＋赤ペンを付けた画像の一覧、Cmd+Enter で送る）。送り先は今の差し戻し API（T-017）
- 触ってよいファイル: `apps/web/src/features/task/review/**`（新規）、`apps/web/src/features/review/**` の流用に必要な最小限
- 完成の条件: 共通の条件。差し戻しで送る中身（文章＋赤ペン）のテスト、OK で完了処理の表示へ切り替わるテスト
- 見た目の条件: `?mock&panel=review` 相当のデータで、レビュー待ちのタスクを 1280px
- 依存: N-012a

### N-012d web: Play・タスクの削除・セッションの停止と追加（2026-12-06 人間の決定で追加。Opus レビュー対象: 削除）
- 種類: ui
- やること: 右のタスク画面に、Play（今の `PlayPanel` の中身を流用。主にレビュー待ち）、タスクの削除（確認つき。何が消えて何が残るかを表示）、実行中セッションの停止と、プリセットを選んだ起動・追加を足す。手動の状態変更・分割表示・親カードの子一覧は足さない
- 触ってよいファイル: `apps/web/src/features/task/**`、`apps/web/src/features/play/**` の流用に必要な最小限、`apps/web/src/dev/` の新規モックと登録1行
- 完成の条件: 共通の条件。削除の確認・停止・追加・Play の起動停止のテスト
- 依存: N-012b
- 状態: needs-human-review

### N-012e 文章だけの差し戻し（2026-12-06 人間の決定で追加。Opus レビュー対象: 外部入力を PTY へ流す）
- 種類: ui
- やること: 画像を添付せずに文章だけで差し戻せるようにする。サーバに API を足し（今の `FeedbackService` の送信・セッション起動・排他の経路を使い、入力の無害化を緩めない）、送った指示は履歴にも残す。画面は添付なしでも送れるようにする
- 触ってよいファイル: `packages/shared/src/**`、`apps/server/src/review/feedback.ts`・`http/routes/media.ts`・`store/**`（＋テスト）、`apps/web/src/features/task/review/**` と必要最小限の dev モック
- 完成の条件: 共通の条件。server のテストを3回連続で失敗0
- 依存: N-012b、N-003（migration の番号のため）
- 状態: needs-human-review

### N-012c web: 完了処理（merge / PR）とプロジェクト設定
- 種類: ui
- やること: OK の後に出す完了処理（`DoneScreen` の確認・実行を `features/task/finish/` に移し、mode で文言とボタンを変える: 「PR を作る」/「base にマージする」）。完了したタスクには結果（PR の URL、またはマージ先とコミット）。設定の `ProjectsSection` に完了処理のモードの選択を足す。中の見出しにモードを出す（モックの「完了処理: PR」）
- 触ってよいファイル: `apps/web/src/features/task/finish/**`（新規）、`flow/done/*`（移動）、`apps/web/src/features/settings/ProjectsSection.svelte`、`apps/web/src/lib/api/client.ts`・`lib/stores/projects.svelte.ts` の最小限
- 完成の条件: 共通の条件。mode ごとの表示・HEAD 不一致・`blockedReason` のテスト
- 見た目の条件: `?mock&finish=ok` と merge の各シナリオを 1280px
- 依存: N-012b、N-003
- 状態: needs-human-review

### N-013 web: 相談 AI（中のタブ2）
- 種類: ui
- やること: `ComposeScreen` を作り直す。履歴の表示（GET）、送信（POST。返りの2件を足す）、各回の使用量（「+2.1k tokens」）と見出しの合計、リセット（確認ダイアログ。「作ったタスクは消えない」）、タスク案のチェック→「選んだ N 件を作成」（今の `selectProposals` を流用）。送信中は入力を止める。409（並走）・400（上限）は固定文言で出す。「すべて」タブでは案内文だけ。feedback の A-1（はみ出し）が出ないこと
- 触ってよいファイル: `apps/web/src/features/chat/**`（新規）、`apps/web/src/lib/stores/ai.svelte.ts`、`apps/web/src/lib/api/client.ts`、`ProjectPane.svelte` の相談タブの差し込み、`apps/web/src/dev/mock-chat.ts`（新規）
- 完成の条件: 共通の条件。送信・リセット・上限・作成のテスト
- 見た目の条件: `?mock#/p/<id>/chat` を 1280px。案が3件以上でも枠内でスクロールし、入力欄が押し出されない
- 依存: N-001、N-010（実サーバとの接続確認は N-002 のマージ後に指示役が行う）

### N-020 web: 使わなくなったものの片付け
- 種類: logic
- やること: `features/flow`・`features/board`（`NewTaskDialog`・`EditTaskDialog` など流用中のものは `features/tasks` へ移す）・`features/battle`・横パネル用の `PlayPanel` / `ReviewPanel` / `TerminalPanel` のうち、どこからも使われていないものと、そのテスト・dev ハーネス・`view-mode` 設定を削除する。参照が残らないことを `rg` で確認
- 触ってよいファイル: `apps/web/src/**`（削除と import の付け替えだけ。挙動を変えない）
- 完成の条件: 共通の条件。`npm run build` の出力に削除したモジュールが含まれない
- 依存: N-011、N-012c、N-012d、N-012e、N-013

### N-021 E2E を新 UI に合わせる
- 種類: logic
- やること: `e2e/` のシナリオを新 UI に書き直す（プロジェクトを選ぶ→相談 AI でタスクを作る→実行→許可→レビュー→差し戻し→OK→完了処理（PR モードはダミーの gh、merge モードはローカルの bare リポジトリ））
- 触ってよいファイル: `e2e/**`
- 完成の条件: `npm run e2e` が3回連続で成功し、プロセスが残らない
- 依存: N-002、N-003、N-020

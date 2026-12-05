# PLAN: soma-kanban v1

仕様: [docs/requirements.md](docs/requirements.md) / [docs/architecture.md](docs/architecture.md)

- 統合用ブランチ: `orch/v1`（`master` から作る）。ワーカーは `--worktree new-child` で、それぞれ別の worktree で作業する
- ワーカー: Sonnet（`--agent claude --model claude-sonnet-5-5`）。同時に動かすのは最大3体
- Opus の最終レビュー対象: T-004（認証まわり）、T-006（プロセス起動・外部入力をPTYへ流す処理）
- 全タスク共通の完成条件: `npm run typecheck && npm test` が通ること（下の各条件に追加で必要）

## 再開メモ（2026-11-26 更新: 実装はすべて完了。残りは人間の確認）
**再開のしかた**: このリポジトリで Claude Code を開き、`/coordinator`（または `/coordinator-sonnet`）で「PLAN.md と PROGRESS.md を読んで、再開メモの続きから進めて」と頼む。状態はすべてファイルとブランチにある（統合ブランチ `orch/v1`、Run `run_101f8f813aef`）。

**2026-11-26 更新**: T-009 を `orch/v1` にマージ済み（`e96d494`。統合テスト server 513 / web 371 / shared 64、server 3回連続で失敗0）。次は T-010c と low⑤（別タスク）。
- **T-009 既知の制限（ユーザー承認で後回し）**: ①撮影の全体バイト予算（128MB）は RSS の上限ではない。`route.fulfill` が CDP 越しに本文を約7倍にコピーするため、40MB×3本で +900MB（頭打ちはあり、無限には増えない）。大きい本文は fulfill を直列化するか、予算に倍率を掛ける。②fix4 で入った退行: 上限内の大きい正常ファイル（30〜40MB）を並列で読むと予算を取り合って共倒れ（6×40MB が 0/6）。`content-length` が分かる応答は先に全量を予約してキューで待たせ、即 abort は長さ不明か宣言長が予算超過のときだけにする。③/proc が読めない Linux で空ファイルが外に残りうる（macOS は対象外）。→ 最後に fix5 としてまとめて出す
- **low⑤は T-005 fix としてマージ済み**（`03cf7f8` の前、`git/worktree.ts`）。
- **T-010c は `orch/v1` にマージ済み（`03cf7f8`、統合 server 542 / web 371 / shared 64）。Opus レビュー OK（high なし）。fix5 にまとめて直すもの**: [medium] `HEAD /api/media/:id/file` で FileHandle が閉じられず GC 任せ（`routes/media.ts`。HEAD は stat 後に `handle.close()` して本文なしで返す）。[low] `sessions/review-dir.ts` の TOCTOU（`.soma` の入れ替えで外に空の review(0700) が作られる。作成後に外なら rmdir）。[low] `services.ts` の撮影で、Chromium 起動待ちにユーザーが Play を止めると `doCapture` が before=stopped と見て Play を再起動する（ライフサイクル経由は `captureTask` に「起動しない」オプション）。[low] `Media.path` の絶対パスが REST/WS に出る（認証済み UI 限定・契約どおり。将来は ID のみに）
- **T-016a は `orch/v1` にマージ済み**（`7b197d4`、見た目は `needs-human-review`。1280px でターミナルのパネルを開くとボードが約340pxに押し込まれ、Todo 列と In Progress の一部しか見えない・カードのタイトルが切れる。ワーカーのスクリーンショットは直前のもの。その後 `d1e488c` で「パネルを狭くしてボードを見えるようにする」変更が入っている＝最終確認で人間が再確認する）。Opus レビュー OK（要修正なし）。low（dev のみ）: ①5173 を別アプリが使っている／Vite 未起動のとき、起動 URL（`devOrigins[0]`）の起動コードがそのページの JS に読まれ得る→ブラウザを開くのを Vite 側に任せる、または README に注意書き。②`npm run dev` が `127.0.0.1:5173` も許可しているが Vite は localhost で待ち受けるので、別プロセスが `127.0.0.1:5173` を取れる余地がある→開く側と同じ1オリジンに絞る
- **T-016b（E2E）は `orch/v1` にマージ済み**（`781067f`。`npm run e2e` が3回連続で成功・プロセス残りなし。システムの Chrome＋`playwright-core`、本番構成のサーバ、ダミーCLI）。E2E で見つかった所見: (1) Board の `dragOverride` が手動ドラッグ後に古いまま残り、サーバが差し戻しでカードを In Progress に動かしても画面が Review のまま → 修正タスク `fix-board-drag`（Sonnet）。(2) 差し戻しは実行中のセッションが必須で、セッションが終了して Review に来たカードには送り先が無い → **T-017（下）**
- **T-017 差し戻しで、実行中のセッションが無ければ同じプリセットで新しいセッションを起動して送る**（ユーザー決定 2026-11-26）。やること: `FeedbackService` の送信前に、タスクに実行中セッションが無ければ、直前のセッションと同じプリセット・同じ worktree で `SessionManager.start` し、起動後の入力受付（`readyPattern`・一定時間の静かさなど。プリセットの扱いを調べて決める）を待ってから指示テキストを送り、カードを In Progress に戻す。同時に2つ起動しない（排他）。起動に失敗したら、カードは動かさずに固定文言のエラー。触るのは `services.ts`・`routes/media.ts`（差し戻しのルート）・`review/feedback.ts`・`sessions/**` の最小限。依存: fix5 のマージ後。**Opus レビュー対象**（外部入力を PTY へ流す処理）。完成の条件: 結合テスト＋E2E に「セッション終了後の差し戻し」を足して `npm run e2e` が通る
- **fix5 と `fix-board-drag` は `orch/v1` にマージ済み**（統合 server 571 / web 376 / shared 64、server 6連続0失敗、`npm run e2e` 成功）。Opus: capture/safe-open/media/services は OK（無限 chunked 200本で RSS 頭打ち、大きい正常ファイルの並列は全件成功、嘘の content-length でもデッドロックなし）。**残りの既知の制限**: ①`ensureReviewDirSync`・`ensureSafeDirectory` は `.soma` の入れ替え競合で外に**空ディレクトリ**が残りうる（RENAME_SWAP を30秒回して 112 / 1630 個。ファイルの作成・取り込みは0件）。Node に mkdirat が無く完全には防げない。直すなら realpath 失敗時も return せず、親の dev/ino を比べて作成直後の空 review を rmdir する。②`SessionStartError` の文言に、競合時に外の絶対パス入りの ENOENT が入りうる。③撮影の 1x40MB でも RSS +441MB（fulfill の固定コスト。3x40MB で +706MB）。④Nit: HEAD・304 でも宣言長ぶん予算を予約する／`captureTask` の重複排除が options を見ない／chunked の `tryReserve` が待ち行列を追い越す
- **T-017 の Opus レビューで出た参考（low・今回は直さない）**: ①差し戻しの HTTP が最悪で 30秒＋停止猶予 6 秒待たされる。②失敗時の位置戻しが、待機中に人が手で動かしたカードも元の列に戻す。③（既存）対象セッションが `waiting`（許可待ち）のとき、末尾の `\r` がダイアログの既定項目を確定しうる（`noteUserInput` と合わせて UI 側で警告するか検討）
- **T-017 は `orch/v1` にマージ済み**（統合 server 579 / web 376 / shared 64、e2e 成功）。Opus レビューで medium 1件（並行リクエストが起動待ちを素通り）→ 修正し、旧実装で落ちる回帰テスト2件を追加。修正後の Opus 再レビューは省略（指摘が具体的で回帰テストで担保。最終確認で必要なら依頼）
- **既知の負荷依存テスト**: 他のワーカーが同時に動いていて負荷が高いときだけ、server 全体の連続実行で1件落ちることがある（Play の `fails on readyTimeoutMs...`、`watcher.test` の `.soma` 入れ替え、`capture.test` の endless chunked などが各1回）。**ワーカーが動いていない静かな状態では server 全体を15回連続で失敗0**（2026-11-26）。判定は、他のワーカーの実行中に落ちたら、静かな状態で再実行して確認する

**止めた時点の状態**
- 完了・`orch/v1` にマージ済み: T-001〜T-008、T-011、T-011b、T-012〜T-015、T-010a、T-010b。統合テストは server 413 / web 371 / shared 64 で、すべて通っている（server は5回連続で失敗0）。**T-009 に含まれていた `pty.ts` の EPERM の修正（`ef11e7e`、元は `7f2f814`）だけは、独立した小さな修正なので先に `orch/v1` へ cherry-pick 済み**（T-009 を後でマージするときは、同じ変更が重なるが、内容は同一なので衝突しないはず）
- 見た目の確認待ち（`needs-human-review`）: T-012 ボード、T-013 ターミナル、T-014 Play・通知、T-015 レビュー・赤ペン。確認用 URL は `npm run dev -w @soma-kanban/web` → `http://localhost:5173/?mock`（`&panel=terminal` / `&panel=play` / `&notify` / `&panel=review`）。**`localhost` で開くこと**（Vite は `127.0.0.1` で待ち受けない）
- 作業中のもの: **なし**（すべての worker は解放済み。worktree も `t-009-review` 以外は片付け済み）。受信済みの報告は `orca orchestration inbox --run run_101f8f813aef`
- T-009 はまだ `orch/v1` に**入っていない**（ブランチ `t-009-review`、最新コミット `675ed87`）。**再レビュー（Opus）の結果は「要修正（high 1 / medium 2）」**。前回の H1・H2・H3・H5・M1・M2 は塞がっていた。残りは次の3つ（**これが「同じ方法で2回続けて失敗」にあたるので、方針は Opus の調査結果＝下の修正方針に従い、Sonnet に最終依頼する**）:
  - **[high] `capture.ts:331-341`**: `route.fetch` は本文を全部メモリに読んでから上限と比べる。`Content-Length` なしの chunked を無限に返すゲームで、サーバのプロセスが 1.6 秒で RSS 2.5GB を超えて落ちる（再現済み）。→ `route.fetch` をやめ、`node:http` で `127.0.0.1:<port>` に自分で取得し、**読みながら上限（50MB）で打ち切る**＋タイムアウトを付ける。`maxRedirects: 0` の扱いと `Location` の検査は今のまま維持する
  - **[medium] `watcher.ts:309-327`（H4 の再突破）**: `lstat→realpath→open` がそれぞれパスを解決し直すため、`.soma` を実ディレクトリと外への symlink に入れ替え続けると、40 秒で外の PNG の中身がコピーされた（`renamex_np(RENAME_SWAP)` で再現済み）。→ **`realpath` 済みの reviewDir からの絶対パスで開き、macOS では `open` に `O_NOFOLLOW_ANY`（`0x20000000`）を付ける**（パスの途中の symlink で `ELOOP` になることを Node で確認済み）。`hashFile`・`readHeader` も同様。Linux など `O_NOFOLLOW_ANY` が無い環境では、`open` したあとの fd に対して `/proc/self/fd/<n>` を `readlink` して、worktree の配下かを確認する
  - **[medium] `feedback.ts:152-166`（M3 の再突破）**: 同じ入れ替えで PNG が worktree の外に作られ（15 秒で 1189 回成功・542 個が外に残った）、書いた後の `realpath` 確認も `rm` もパスで解決し直すので、外のファイルが残る。→ `open` に `O_CREAT|O_EXCL|O_NOFOLLOW_ANY`、後始末は fd ベースで確認する
  - low: ①`routeWebSocket` はページのフレームにしか効かず、Worker 内の `new WebSocket` と SharedWorker は別ポートへ TCP 接続できる（データは届かない）→ `fulfill` するレスポンスに CSP（`connect-src 'self'; worker-src 'self' blob:`）を付ける。②起動オプションだけでは TURN over TCP は止まらず、今は `initScript` が唯一の防御（iframe・about:blank・srcdoc・popup では効いている）→ コメントを直し、テストを足す。③`safe-dir` の `realpath` が投げた `EINVAL`（絶対パス入り）が `FeedbackError` にならず生のまま `send()` から出る → `FeedbackError` に包み、T-010c のハンドラでも固定の文言に変換する。④定期の再走査が前の走査の完了を待たずに重なる、`handled` が消えたファイルの分を消さない → 重ならないようにし、消えたファイルの分を掃除する。⑤（推測）`git/worktree.ts` の `ensureSomaExcluded` が、エージェントが書き換えられる `.git` ファイルの `gitdir` に従って `info/exclude` を追記する → worktree の外に追記できる可能性。T-005 の領域なので別に確認する。⑥（推測）`pty.ts` の `EPERM` 無視で、setuid の子孫しか残っていないグループへの `kill` が成功したように見える。害は小さいので記録のみ
  - 直したら、`watcher.test.ts` を30回連続、server 全体を6回連続で回してから、もう一度 Opus に再々レビューを依頼する

**再開後の手順**
1. T-009 を、上の修正方針で Sonnet に最終依頼（fix3。worktree `t-009-review` に `send` するか、新しく起動する）→ 再々レビュー（Opus）→ OK ならマージ。T-010b は `rm -rf packages/shared/dist` → `npm run typecheck && npm test && npm run build`、`npm test -w @soma-kanban/server` を連続で複数回、実サーバと `ws` で実際に接続して確かめてからマージ
2. T-010c（メディア・差し戻しのルートと撮影・取り込みの結線）。T-009 のマージ後。上の「T-010c への追加の注意」を指示に入れる
3. T-016（`App.svelte` への結線と E2E）。`npm run dev` で実サーバにつなぐとき、Vite の proxy 経由だと Host が `localhost:5173` になり T-004 の Host/Origin 検証で 403 になる。dev 用の許可オリジン（環境変数）と proxy 設定を入れる。web の `aggregateSessionStatus` を shared のものに置き換える。T-011 の `tasks.move` は他のカードの order を返さないので、画面側は成功後に `tasks.load()` している
4. 全体の最終確認（実サーバで、ボード→セッション→Play→レビュー→赤ペンの差し戻しまで）と、人間による見た目の確認。`master` への統合・push は人間が行う

**運用上の注意（今回わかったこと）**
- 判定はワーカーの報告を信用せず、必ず自分で `rm -rf packages/shared/dist` のあとに typecheck・test・build を実行する。**テストは1回では足りない**: T-006・T-009 で、macOS 固有の `kill` の EPERM や、偽タイマーと実 I/O の競合による不安定さが、繰り返し回して初めて見つかった（server 全体を5〜6回連続）
- セキュリティに関わるタスク（認証・プロセス起動・外部入力の取り込み・撮影）は、Opus の読み取り専用レビューを必ず挟む。T-004 と T-009 で、自分の確認では見つからなかった high が見つかっている
- 並行ワーカーが同じ `main.ts` / `mock-api.ts` に追記すると衝突する。意味の変わらない衝突でなければ、マージを取り消してワーカーに解消を頼む
- ワーカーは Mac のスリープやネットワーク断・使用量の上限で止まることがある（`escalation` の `stopReason=errored`）。作業は worktree に残っているので、`orca orchestration send` で再開を頼む。作業が長いタスクは「こまめに commit」を指示に入れる
- 指示文は、バッククォートを含む文章を `--body "..."` に直接入れるとシェルに実行される。長い指示はファイルに書いて `$(cat file)` で渡す

## 進め方
T-001 → T-002 の順に1つずつ。その後は server（T-003〜T-010）と web（T-011〜T-015）を並行して進め、最後に T-016 で結合する。各タスクの依存は、それぞれの「依存」欄に書いてある。

## タスク

### T-001 モノレポの土台
- 種類: logic
- やること: npm workspaces（`apps/server`, `apps/web`, `packages/shared`）、共通の tsconfig、vitest。server は Hono + tsx、web は Svelte 5 + Vite。ルートに `dev` / `build` / `start` / `test` / `typecheck` スクリプトを置く。`start` は web をビルドしてから server を起動する。`CLAUDE.md` を作り、セットアップとテストの手順を書く。web のデザイントークン（CSS変数）の雛形と、ライト/ダークの切り替え
- 触ってよいファイル: リポジトリ直下の設定ファイル、`apps/*/` の雛形、`packages/shared/` の雛形、`CLAUDE.md`
- 完成の条件: `npm install && npm run typecheck && npm test && npm run build` が通る
- 依存: なし
- 状態: completed

### T-002 共有の型と API 契約
- 種類: logic
- やること: `packages/shared` にデータモデル（architecture.md）、REST のリクエスト/レスポンスの型、WS メッセージの型（`pty:data` / `pty:input` / `pty:resize` / `session:status` / `task:moved` / `media:added` / `play:state` / `notify`）を定義する。WS メッセージには型ガードを付ける
- 触ってよいファイル: `packages/shared/**`
- 完成の条件: 型ガードのテストが通る
- 依存: T-001
- 状態: completed

### T-003 Store（node:sqlite）
- 種類: logic
- やること: マイグレーション（バージョン管理つき）と、全エンティティのリポジトリを作る。DB の場所は `SOMA_KANBAN_HOME`（デフォルトは `~/.soma-kanban`）。テストでは一時ディレクトリを使う。Task の `column` と `order` の並べ替え、manualOverride フラグも含める
- 触ってよいファイル: `apps/server/src/store/**`
- 完成の条件: `npm test -w apps/server -- store` が通る（CRUD、並べ替え、再オープン後もデータが残ること）
- 依存: T-002
- 状態: completed

### T-004 セキュリティと HTTP の骨組み
- 種類: logic（Opus の最終レビュー対象）
- やること: `127.0.0.1` でのみ bind する。起動ごとにトークンを生成し、ブラウザで開くURLに含める。API と WS はトークンで保護する（Cookie は httpOnly + SameSite=Strict）。`Host` と `Origin` を許可リストで検証する。ビルド済みの web を静的配信する。起動時にブラウザを開く
- 触ってよいファイル: `apps/server/src/http/app.ts`, `apps/server/src/http/security/**`, `apps/server/src/main.ts`
- 完成の条件: `npm test -w apps/server -- security` が通る（トークンなし→401、不正な Host/Origin→403、WS のアップグレード拒否）
- 依存: T-002
- 状態: completed

### T-005 ProjectScanner / WorktreeService
- 種類: logic
- やること: ScanRoot 配下の git リポジトリを検出する（深さ1）。worktree を `<project>/../.soma-worktrees/<project>/<branch>` に作成・削除する（`--force` は使わない）。`.git/info/exclude` に `.soma/` を追加する。git は `execFile` で呼ぶ（シェルを経由しない）
- 触ってよいファイル: `apps/server/src/git/**`
- 完成の条件: `npm test -w apps/server -- git` が通る（一時ディレクトリに作った git リポジトリで検証する）
- 依存: T-002
- 状態: completed

### T-006 SessionManager
- 種類: logic（Opus の最終レビュー対象）
- やること: node-pty でプリセットのコマンドを起動する（引数は配列で渡し、シェルを経由しない）。リングバッファでの再接続リプレイと SessionLog への追記。サーバ起動時に残っていた running のセッションを `orphaned` にする。環境変数 `SOMA_KANBAN_SESSION_ID` / `SOMA_KANBAN_URL` / `SOMA_KANBAN_TOKEN` / `SOMA_REVIEW_DIR` を渡す。Claude Code のプリセットのときだけ、`--settings` に hooks の JSON を付ける（hook はサーバが落ちていても失敗しない・タイムアウト1秒）。Claude Code / Codex / Gemini のプリセットを初期データとして入れる
- 触ってよいファイル: `apps/server/src/sessions/**`
- 完成の条件: `npm test -w apps/server -- sessions` が通る（`node -e` などの短いコマンドで、起動・入力・出力・終了コード・リプレイ・orphaned を検証する。Claude 本体は起動しない）
- 依存: T-002, T-003
- 状態: completed

### T-007 状態判定と通知
- 種類: logic
- やること: 出力からの状態判定（idleMs、デフォルト5秒）と hook イベントの優先。複数セッションの集約と、列の自動移動（手動優先）。Notifier は WS への `notify` と macOS 通知（`osascript` は `execFile` で、メッセージはエスケープする）
- 触ってよいファイル: `apps/server/src/status/**`
- 完成の条件: `npm test -w apps/server -- status` が通る（集約ルール、手動優先、hook の優先を偽のタイマーで検証する）
- 依存: T-003, T-006
- 状態: completed

### T-008 PlayService
- 種類: logic
- やること: 実行コマンドの自動判定（`dev` スクリプト / `index.html` だけなら内蔵の静的サーバ / PlayConfig での上書き）。空きポートの割り当て（`PORT` と `--port` の両方で渡す）。標準出力の URL か readyPattern で起動完了を判定する。同じタスクでは1つだけ起動し、再度押したら再起動する。サーバ終了時に子プロセスも止める
- 触ってよいファイル: `apps/server/src/play/**`
- 完成の条件: `npm test -w apps/server -- play` が通る（静的プロジェクトと最小の Vite プロジェクトで起動を確認し、ポートが重ならないこと）
- 依存: T-002, T-003
- 状態: completed

### T-009 レビュー（撮影・取り込み・差し戻し）
- 種類: logic
- やること: CaptureService（Playwright で PlayService の URL を開き、スクショと動画5秒を撮る。Chromium が無いときは撮影をスキップして警告を出す）。ReviewWatcher（`.soma/review/` を監視し、画像・動画の拡張子だけ取り込む）。メディアを `~/.soma-kanban/media/<taskId>/` に保存する。差し戻し: PNG を `.soma/feedback/<id>.png` に書き出し、指示テキストをセッションの PTY に送り、カードを In Progress に戻す
- 触ってよいファイル: `apps/server/src/review/**`
- 完成の条件: `npm test -w apps/server -- review` が通る（取り込みと差し戻しのテストは必須。撮影のテストは Chromium があるときだけ実行する）
- 依存: T-003, T-006, T-008
- 状態: completed（Opus 再々々レビューで medium 2件が残ったが、ユーザー承認でマージ。「T-009 既知の制限」を参照）

### T-010 は 3 つに分割した（1タスク30分以内にするため）
- **T-010a**: サービスの束ね（`services.ts`、`EventBus`）と REST ルート（プロジェクト・ScanRoot・タスク・セッション・プリセット・Play・hooks）、`main.ts` の結線と終了処理。依存: T-003〜T-008、T-011b
- **T-010b**: WebSocket（`ws`。チケットの検証、`pty:subscribe` の冪等化と replay、`pty:input` → `write` と `noteUserInput`、`EventBus` の配信、バックプレッシャ、ping）。依存: T-010a
- **T-010c**（T-010a のワーカーからの申し送りを含む）: メディア・差し戻しのルート（`mediaFile` の配信は `nosniff` と `Content-Security-Policy: sandbox`、`annotations`）と、撮影・取り込みの結線（セッション終了で `captureTask`、セッション開始で `ReviewWatcher.watch`、`media:added` の配信）。依存: T-009（マージ後）、T-010a
以下は、元の T-010 の記述（3つに分けた上で、各部分に読み替える）。

### T-010 REST / WS ルートの結線
- 種類: logic
- やること（追加: **`pty:subscribe` は冪等にする**。実 WsClient が再接続で購読を自動再送するうえ、TerminalPane も再接続時に `reset` して `subscribe` するため、同じ接続・同じセッションの二重 `subscribe` が来る。replay は最初の1回だけ送り、2回目以降は無視する）: T-003〜T-009 を `apps/server/src/http/routes/**` で API に結線する。WS はセッションごとの購読、全体イベントの配信、`/api/hooks/:event` の受け口
- 触ってよいファイル: `apps/server/src/http/routes/**`, `apps/server/src/main.ts`
- 完成の条件: `npm test -w apps/server -- routes` が通る（主要な API の結合テスト）
- 依存: T-004〜T-009
- 状態: pending

### T-011 web: API / WS クライアントとストア
- 種類: logic
- やること: トークン付きの fetch ラッパー、自動再接続する WS クライアント、Svelte 5 の runes を使ったストア（projects / tasks / sessions / media）
- 触ってよいファイル: `apps/web/src/lib/api/**`, `apps/web/src/lib/stores/**`
- 完成の条件: `npm test -w apps/web -- api` が通る（API はモックする）
- 依存: T-002
- 状態: completed

### T-012 web: ボード
- 種類: ui
- やること: 4列のボード、svelte-dnd-action による D&D、カード（状態バッジ・サムネイル・▶）、プロジェクトの絞り込み、タスク作成ダイアログ（worktree を作るかどうか）、設定画面（ScanRoot・手動追加・プリセット・通知のON/OFF）
- 触ってよいファイル: `apps/web/src/features/board/**`, `apps/web/src/features/settings/**`, `apps/web/src/App.svelte`
- 完成の条件: コンポーネントテスト（作成・列移動・絞り込み）が通る
- 見た目の条件: `/` を 1280px と 1920px で確認
- 依存: T-011
- 状態: needs-human-review

### T-013 web: ターミナル
- 種類: ui
- やること: xterm.js + addon-fit。タブ/分割表示、再接続時のリプレイ、リサイズの送信
- 触ってよいファイル: `apps/web/src/features/terminal/**`
- 完成の条件: コンポーネントテスト（WS はモック）が通る
- 見た目の条件: カードを開いたターミナルのパネルを 1280px で確認
- 依存: T-011
- 状態: needs-human-review

### T-014 web: Play プレビューと通知
- 種類: ui
- やること: iframe プレビュー（別タブで開く・再起動ボタン）、ブラウザ通知、効果音、未読バッジ
- 触ってよいファイル: `apps/web/src/features/play/**`, `apps/web/src/features/notify/**`
- 完成の条件: コンポーネントテストが通る
- 見た目の条件: プレビューのパネルを 1280px で確認
- 依存: T-011
- 状態: needs-human-review

### T-015 web: レビューギャラリーと赤ペン
- 種類: ui
- やること: メディアのギャラリーと横並びの比較、動画のフレーム選択、Canvas 2D による書き込み（ペン・矢印・矩形・テキスト・取り消し）、コメントを添えての送信
- 触ってよいファイル: `apps/web/src/features/review/**`
- 完成の条件: コンポーネントテスト（書き込み→合成PNGの生成→送信 API の呼び出し）が通る
- 見た目の条件: レビューのパネルを 1280px で確認
- 依存: T-011
- 状態: needs-human-review

### T-016 結合と E2E（T-016a: App.svelte の結線と dev の実サーバ接続 / T-016b: E2E に分割。2026-11-26）
- 種類: ui
- やること: パネルを `App.svelte` に組み込む。Playwright の E2E で主要な流れを確認する（`SOMA_KANBAN_HOME` を一時ディレクトリにし、エージェントの代わりにダミーのCLIプリセットを使う）。流れ: プロジェクト登録 → タスク作成 → セッション起動 → 終了で Review へ移動 → 差し戻し
- 触ってよいファイル: `e2e/**`, `apps/web/src/App.svelte`, パネルの組み込みに必要な最小限の箇所
- 完成の条件: `npm run e2e` が通る
- 見た目の条件: `/` を 1280px で確認
- 依存: T-010, T-012〜T-015
- 状態: pending

## 後続タスクへの申し送り（レビューで決まったこと）
- **T-010（結線）**: `createApp` の認証コンテキストから `hookTokens`・`consumeTicket`・`verifyUpgrade` を取り、`SessionManager` に `hookTokens` を渡す。`/api/hooks/:event` のハンドラでは、本文の `sessionId` を `isHookRequestForSession(c, sessionId)` で確認する。サーバ終了時は、`SessionManager.shutdown()` の完了を待ってからプロセスを終了する（`main.ts` の強制終了の3秒より長くかかり得るため、待ち時間を見直す）。ルートはすべて `/api/*` の下に置く（認証は既定で拒否）
- **T-011 追加修正（T-004 マージ後に新規タスク）**: 起動時に URL の `#code=` を読み、**直後に `history.replaceState` で消して**、`POST /api/auth/exchange` でセッショントークンに交換し `localStorage` に保存する。すべての API に `Authorization: Bearer` を付ける。WS は `POST /api/auth/ws-ticket` で取ったチケットを `?ticket=` で渡す（再接続のたびに取り直す）。Cookie は使わない。`apps/web/package.json` にも `pretest` / `pretypecheck`（shared のビルド）を足す
- **T-015（レビューUI）**: `<img>` / `<video>` は Bearer を付けられないので、メディアは `fetch`（Bearer）→ `Blob` → `URL.createObjectURL` で表示する。使い終わったら `revokeObjectURL`。CSP は `img-src blob:` / `media-src blob:` を許可済み
- **T-007（状態判定）**: `SessionManager.markStatus` / `onOutput` / `onStatus` を使う
- **既知の許容**: 起動コード（1回限り・120秒）が `open` の引数に載る。他ユーザーが `ps` で見て先に交換できる余地があるが、1人用のローカルツールなので許容する

- **T-010c への追加の注意（T-010a で判明）**: (1) `createServices` では `SessionManager` の `prepareWorkdir`（`.soma/` の git 除外登録）が**未結線**。`createWorktree: false` のタスク（プロジェクト直下で動く）では `.soma/review` が git の未追跡ファイルとして現れてしまう。T-010c で、`ReviewWatcher.watch` の前に `ensureSomaExcluded(workdir)`（T-005）を呼ぶ。(2) `SessionManager.start` が `<cwd>/.soma/review` を `mkdir -p` している（T-006）。エージェントが `.soma` を symlink に差し替えていると、外にディレクトリが作られる（空ディレクトリのみで影響は小さいが、T-009 の `safe-dir.ts` と整合させたい）。T-010c で、`prepareWorkdir` に `safe-dir` の確認付き `mkdir` を結線して、`SessionManager` の `mkdir -p` を置き換えるか、`SOMA_REVIEW_DIR` の作成を `safe-dir` 経由にする。(3) エラー変換は `app.onError` ではなくサブアプリの `onError` に置いてある（T-004 の `onError` は未変更）。T-010b・T-010c のルートも、同じサブアプリに登録するか、同じ変換を使う

## 決定事項（承認時）
- パッケージマネージャは npm workspaces
- ワーカーは `npx playwright install chromium` を実行してよい（撮影と E2E に必要）

---

# PLAN: v1.1 AIと話してタスクを立てる

統合用ブランチ: `orch/ai-task-chat`（このブランチ `task/ai-162ed818` から作る）。共通の完成条件は v1 と同じ（`npm run typecheck && npm test && npm run build`）。

## 決定事項（ユーザー確認済み 2026-11-27）
- 対話はタスク作成ダイアログ内のチャットUI。AIは**複数件の下書き**（分割提案）を返せる。作成は必ずユーザーが選んで確定する（AIは直接タスクを作らない）
- AI は既存プリセットの CLI を**非対話実行**する（`claude -p` / `codex exec` / `gemini -p`）。API キーは持たない
- リポジトリは**読み取り専用**で見せる。ただし毎回全部は読ませない: ①プロジェクト概要（起動時に自動生成・手動で再生成・手で編集可）②ロール別テンプレ（エンジニア・デザイナー）を最初に**全部**渡し、どれを使うかは AI が要望から選ぶ（UI で選ばせない）
- DB スキーマは変えない。概要とロール別テンプレは `SOMA_KANBAN_HOME/ai/` 配下のファイルに置く

## 置いた仮定（承認時に確認）
- A1: 起動時の自動生成は「キャッシュが無い or HEAD が変わった」プロジェクトのうち、**未完了タスクがあるものだけ**を直列で1つずつ。それ以外はチャットを最初に開いたときに生成する（スキャンで大量にプロジェクトがあっても AI を一斉に呼ばないため）
- A2: 非対話実行の引数は、コマンド名（basename）が `claude` / `codex` / `gemini` のときだけ組み立てる。それ以外のプリセットは「チャット非対応」と表示する（任意コマンドに会話を流さない）
- A3: プロンプトは argv ではなく stdin で渡す（長さ制限と `ps` への露出を避ける）

## タスク

### C-001 共有の契約
- 種類: logic
- やること: `packages/shared` に型とパスを追加。`TaskDraft {title, description}`、`TaskChatMessage {role:'user'|'assistant', content}`、`POST /api/projects/:id/task-chat`（`{presetId, messages}` → `{reply, drafts}`）、`GET/PUT /api/projects/:id/ai-context`（概要の取得・手動編集）、`POST .../ai-context/refresh`（再生成）、`GET/PUT /api/ai/roles`（ロール別テンプレ一覧・保存）。型ガードのテスト付き
- 触ってよいファイル: `packages/shared/**`
- 完成の条件: `npm test -w @soma-kanban/shared` と `npm run typecheck`
- 依存: なし
- 状態: pending

### C-002 server: AI 実行器・プロンプト・下書きの解析
- 種類: logic（**Opus レビュー対象**＝外部プロセス起動・リポジトリ由来の文字列を扱う）
- やること: `apps/server/src/ai/` に ①`runner.ts`: プリセットから非対話コマンドを組み立てて `execFile`（シェル無し）で実行。cwd=プロジェクト、プロンプトは stdin、タイムアウト・出力上限あり、プリセットの env を使う、読み取り専用の指定（claude は `--permission-mode plan` 等、各 CLI で確認して決める）。A2 の非対応は固定文言のエラー ②`prompt.ts`: 概要＋全ロールテンプレ＋会話履歴＋「JSON の drafts で返す」指示を合成（ユーザー入力・概要は区切りで囲む） ③`drafts.ts`: 返答から drafts を抽出し、title/description の長さ上限（tasks.ts と同じ）で検証。壊れた JSON は reply だけ返す
- 触ってよいファイル: `apps/server/src/ai/{runner,prompt,drafts}.ts` とそのテスト
- 完成の条件: `npm test -w @soma-kanban/server -- ai`。ダミー CLI（スクリプト）で実行・タイムアウト・出力超過・不正 JSON・非対応コマンドをテスト
- 依存: C-001
- 状態: pending

### C-003 server: プロジェクト概要とロール別テンプレの保存・生成
- 種類: logic
- やること: `apps/server/src/ai/context-store.ts`（`SOMA_KANBAN_HOME/ai/projects/<projectId>/overview.md`。先頭に生成時の HEAD と手編集フラグ）、`roles.ts`（`ai/roles/*.md`、初回にエンジニア・デザイナーを seed。ユーザーが消したものは復活させない）、`overview.ts`（C-002 の runner で「構成・技術・規約を要約」させる。手編集済みは自動再生成で上書きしない）、起動時の自動生成（A1。`main.ts` から呼べる関数だけ作る）。ファイル名はIDを検証して path traversal を防ぐ
- 触ってよいファイル: `apps/server/src/ai/{context-store,roles,overview}.ts` とそのテスト
- 完成の条件: `npm test -w @soma-kanban/server -- ai`（一時ディレクトリ。seed・手編集の保護・HEAD 変化での再生成・不正な ID の拒否）
- 依存: C-001、C-002（runner のインターフェースのみ）
- 状態: pending

### C-004 server: ルートと結線
- 種類: logic
- やること: C-001 のエンドポイントを実装し、`services.ts` / `main.ts` に結線。チャットは同一プロジェクトで同時実行しない（排他）。エラーは固定文言（絶対パス・CLI の出力をそのまま返さない）。認証・Host/Origin は既存のガード配下
- 触ってよいファイル: `apps/server/src/http/routes/ai.ts`、`routes/index.ts`、`services.ts`、`main.ts`
- 完成の条件: `npm run typecheck && npm test`（ルートの結合テスト＋ダミー CLI）
- 依存: C-002, C-003
- 状態: pending

### C-005 web: チャット UI
- 種類: ui
- やること: `NewTaskDialog` にチャット欄（メッセージ一覧・入力・送信中表示）。AI の drafts をチェック付きカードで並べ、選んで「作成」すると既存の task 作成 API で一括作成（title/description は編集可）。プリセットが非対応・タイムアウト時は固定文言。チャットを使わず従来の手入力でも作れる。`lib/api` と `lib/stores` に追加、`dev/mock-api.ts` にモックを追加
- 触ってよいファイル: `apps/web/src/features/board/NewTaskDialog.*`、`apps/web/src/features/board/chat/**`、`apps/web/src/lib/**`、`apps/web/src/dev/mock-api.ts`
- 完成の条件: `npm test -w @soma-kanban/web`。見た目の条件: `http://localhost:5173/?mock` で新規タスクを開き、375px と 1280px で確認（CSS 変数のみ使用・色の直書き禁止）
- 依存: C-001
- 状態: pending

### C-006 web: 設定（概要とロール別テンプレ）
- 種類: ui
- やること: 設定ダイアログに「AI」セクション。プロジェクトごとの概要の表示・編集・再生成ボタン（生成中表示）、ロール別テンプレの一覧・編集・追加・削除
- 触ってよいファイル: `apps/web/src/features/settings/**`、`apps/web/src/dev/mock-api.ts`（C-005 の後に追記のみ）
- 完成の条件: `npm test -w @soma-kanban/web`。見た目の条件: `/?mock` の設定を 375px と 1280px で
- 依存: C-001、C-005（mock-api の衝突回避のため C-005 マージ後）
- 状態: pending

### C-007 E2E
- 種類: logic
- やること: 既存の `e2e/` にダミー CLI（`claude` 相当のスクリプト）を使ったシナリオを追加: チャットで要望→drafts 2件→1件だけ選んで作成→ボードに出る
- 触ってよいファイル: `e2e/**`
- 完成の条件: `npm run e2e` が3回連続で成功
- 依存: C-004, C-005
- 状態: pending

## 進め方
1. C-001 を先に1体で。マージ後、C-002 と C-005 を並行（触るファイルが重ならない）。C-002 マージ後に C-003 → C-004。C-005 マージ後に C-006。最後に C-007
2. C-002 は Opus の読み取り専用レビューを必ず挟む（プロンプトインジェクション経由でタスク以外が実行されないか、argv/env/パスの漏れ、タイムアウト後のプロセス残り）
3. C-005・C-006 は `needs-human-review`（見た目は人間が最終確認）
4. push・PR・main へのマージは人間が行う

---

# PLAN: v1.3 一本道フロー（Compose → Run → Notify → Review → Done）

設計: [docs/flow.md](docs/flow.md) / 親 Issue: #20（子 #21〜#25）。統合用ブランチ: `orch/flow`（このブランチ `guriguri00451/feat-web-ui-sfc-rpg-phase-1` から作る。docs/flow.md とバトル UI Phase 1 を含む）。共通の完成条件は v1 と同じ（`npm run typecheck && npm test && npm run build`）。ワーカー: Sonnet、同時に最大3体。push・PR・マージは人間。

## 決定事項（ユーザー確認済み 2026-11-29）
- ボード中心をやめ、Compose / Run / Review / Done の一本道を主導線にする。ボードは俯瞰用に降格（消さない）
- 「コンソールを見なくていい」の基準は、**今やっていること一行 + 許可待ち承認ボタン + 完了通知**。ターミナルは「詳細」から開く逃げ道として残す
- 実装はフロー先行で作り直す（server の既存部品は再利用。UI の導線を作り直す）
- Done（push + PR）は新規実装。push 先は当該タスクの作業ブランチだけ。押す前に内容を見せて確定させる

## 置いた仮定（承認時に確認）
- B1: 「今やっていること一行」は、まず**既存の `lastMeaningfulLine`（`status/ansi.ts`）で作る**（LLM は呼ばない）。品質が足りなければ後で別 Issue。理由: コスト0・遅延0で、まず導線を通せる
- B2: Run で同時に実行できるのはユーザー操作上は1タスク（選んで1つ実行）。サーバ側の同時実行制限は変えない（orchestration の子は従来どおり並行）
- B3: `gh` が無い・未ログインのとき Done は「PR を作れない」固定文言で止まる。push だけの縮退はしない（半端な状態を作らないため）
- B4: ナビの置き場所は、画面上部のステップバー（Compose / Run / Review / Done）+ ボードは「ボード」ボタンで切替。バトル UI は Run の見せ方の1つとして既存のトグルを残す

## 触るファイルの衝突ルール
- `App.svelte` と `dev/mock-api.ts` は衝突しやすい。**`App.svelte` は F-001 だけが変更する**。他の web タスクは `features/flow/<段階>/**` に閉じ、`mock-api.ts` は末尾への追記のみ（タスクの順にマージして衝突を避ける）

## タスク

### F-000 共有の契約
- 種類: logic
- やること: `packages/shared` に追加。①WS `task:progress { taskId, line }`（一行の進捗。最大長を定数で持つ）②`GET /api/tasks/:id/finish-preview` → `FinishPreview { branch, baseBranch, commitCount, diffStat, canCreatePr, blockedReason? }`、`POST /api/tasks/:id/finish`（`{ expectedHead }` → `{ prUrl }`。`expectedHead` はプレビュー時の HEAD。違えば 409 で再確認を促す）③型ガードのテスト
- 触ってよいファイル: `packages/shared/**`
- 完成の条件: `npm test -w @soma-kanban/shared` と `npm run typecheck`
- 依存: なし
- 状態: pending

### F-001 web: ナビの骨組み（#23）
- 種類: ui
- やること: `features/flow/` に `flow-nav.ts`（現在の段階・選択中タスクを持つ純粋な状態。URL ハッシュと同期）、`FlowShell.svelte`（ステップバー + 段階ごとの差し込み口。中身は空の仮表示でよい）、通知クリックで該当タスクの Run / Review へ直行する処理（`notify-effects` の `onOpenTask` を差し替え）。`App.svelte` に結線（ボードは「ボード」ボタンで切替。既存の `?mock` 系クエリは壊さない）。**App.svelte を触るのはこのタスクだけ**
- 触ってよいファイル: `apps/web/src/App.svelte`、`apps/web/src/features/flow/{flow-nav.ts,FlowShell.svelte}` とそのテスト、`features/board/AppHeader.svelte`、`features/notify/**`（最小限）
- 完成の条件: `npm test -w @soma-kanban/web`（通知→遷移、段階遷移の純粋関数のテスト）。見た目の条件: `/?mock` で 375px と 1280px
- 依存: F-000
- 状態: pending

### F-002 server: 進捗一行の配信（#22 の server 側）
- 種類: logic
- やること: `StatusEngine` が出力から B1 の一行を作り、変化したときだけ（間引き: 1秒に1回まで）WS `task:progress` を流す。ANSI・制御文字を除去し、最大長で切る。セッション終了・タスクが running でなくなったら空にして流す。許可待ち（waiting）のときは、待っている内容（ダイアログの質問文）が一行に出るようにする
- 触ってよいファイル: `apps/server/src/status/**`、`apps/server/src/ws/**`（最小限）、`services.ts`（結線のみ）
- 完成の条件: `npm test -w @soma-kanban/server -- status ws`（間引き・サニタイズ・終了時のクリア・waiting の質問文）。server 全体も1回通す
- 依存: F-000
- 状態: pending

### F-003 server: Done（push + PR）（#25 の server 側）
- 種類: logic（**Opus レビュー対象**＝外向きの操作・外部プロセス起動）
- やること: `apps/server/src/git/finish.ts` と `routes/finish.ts`。①プレビュー: タスクの worktree で、ブランチ名・基準ブランチ・コミット数・`diff --stat`・現在の HEAD を返す。`gh` の有無とログイン状態を確認して `canCreatePr` に反映 ②確定: `expectedHead` が現在の HEAD と一致するときだけ、当該タスクの作業ブランチを `git push -u origin <branch>`、`gh pr create` で PR を作り URL を返す。**`git/integration.ts` の許可リストには足さず、別の入口にする**。許可するのは `push` と `gh pr create` だけ。push 先は `Task.branch` だけ（空・`main`/`master`/`develop`・`orch/*` 以外の保護ブランチは入口で拒否）。引数は配列で渡す（シェル無し）。エラーは固定文言（絶対パス・CLI の生出力を出さない）。成功したらタスクを done へ
- 触ってよいファイル: `apps/server/src/git/finish.ts`、`apps/server/src/http/routes/finish.ts`、`routes/index.ts`、`services.ts`（結線）とそのテスト
- 完成の条件: `npm test -w @soma-kanban/server -- finish`。ダミーの bare リポジトリ（remote）と `gh` スタブ（PATH 差し替え）で: 正常 / HEAD 不一致 409 / 保護ブランチ拒否 / `gh` 無し / push 失敗 / 二重実行（排他）
- 依存: F-000
- 状態: pending

### F-004 web: Compose 画面（#21）
- 種類: ui
- やること: `features/flow/compose/`。左にチャット、右にタスク案リスト（作成済みの todo タスク。選んで「実行」→ Run へ）。`NewTaskDialog` 内のチャット（`features/board/chat/**`）を再利用し、ダイアログ側の入口は残す。手入力で作る導線も残す
- 触ってよいファイル: `apps/web/src/features/flow/compose/**`、`features/board/chat/**`（再利用のための最小限の変更）、`dev/mock-api.ts`（追記のみ）
- 完成の条件: `npm test -w @soma-kanban/web`。見た目の条件: `/?mock` の Compose を 375px と 1280px で
- 依存: F-001
- 状態: pending

### F-005 web: Run の進捗ビュー（#22 の web 側）
- 種類: ui（承認ボタンは外部入力を PTY へ流すので **Opus レビュー対象**）
- やること: `features/flow/run/`。選択タスクの「今やっていること一行」（WS `task:progress`）、セッション状態、許可待ちのときの承認ボタン（承認 / 拒否 / 詳細を開く）、「詳細」でターミナルを開く。承認は PTY へ1文字だけ送る専用の経路にする。**既知の問題**: 末尾の `\r` が既定項目を確定しうる（T-017 の参考③）ので、承認で送る内容をプリセットごとに確認し、確信が持てないものは承認ボタンを出さず「詳細を開く」だけにする
- 触ってよいファイル: `apps/web/src/features/flow/run/**`、`lib/stores/**`（progress の追加）、`dev/mock-api.ts`（追記のみ）、必要なら `apps/server/src/http/routes/sessions.ts`（承認用の入力経路。最小限）
- 完成の条件: `npm test -w @soma-kanban/web`。見た目の条件: `/?mock` の Run（実行中・許可待ち・完了）を 375px と 1280px で
- 依存: F-001、F-002
- 状態: pending

### F-006 web: Review 画面（#24）
- 種類: ui
- やること: `features/flow/review/`。既存の `MediaViewer`・`Annotator`・差し戻し（`ReviewPanel` の中身）を、パネルではなく1画面にまとめる（画像・動画を大きく）。「OK」で Done へ、「差し戻し」で Run に戻る
- 触ってよいファイル: `apps/web/src/features/flow/review/**`、`features/review/**`（再利用のための最小限の変更。既存の `ReviewPanel` は残す）、`dev/mock-api.ts`（追記のみ）
- 完成の条件: `npm test -w @soma-kanban/web`。見た目の条件: `/?mock` の Review を 375px と 1280px で（画像・動画・赤ペン）
- 依存: F-001
- 状態: pending

### F-007 web: Done 画面（#25 の web 側）
- 種類: ui
- やること: `features/flow/done/`。プレビュー（ブランチ名・コミット数・差分の要約・`canCreatePr` / `blockedReason`）を見せ、確定ボタンで `POST finish`。409 のときは再取得して「内容が変わりました」と出す。成功したら PR の URL を表示（外部 URL を新規タブで開く）。`lib/api` に追加
- 触ってよいファイル: `apps/web/src/features/flow/done/**`、`lib/api/**`、`dev/mock-api.ts`（追記のみ）
- 完成の条件: `npm test -w @soma-kanban/web`。見た目の条件: `/?mock` の Done（通常・`gh` 無し・409・成功）を 375px と 1280px で
- 依存: F-001、F-003、F-006（mock-api の衝突回避のため F-006 マージ後）
- 状態: pending

### F-008 E2E
- 種類: logic
- やること: `e2e/flow.e2e.ts`。ダミー CLI で: チャットで要望 → drafts から1つ作成 → 実行 → 進捗一行が出る → 完了通知 → Review → OK → Done（ダミー remote と `gh` スタブ）→ PR の URL が出る。差し戻しの分岐も1本
- 触ってよいファイル: `e2e/**`
- 完成の条件: `npm run e2e` が3回連続で成功
- 依存: F-004、F-005、F-006、F-007
- 状態: pending

## 進め方
1. F-000 を先に1体で。マージ後、**F-001・F-002・F-003 を並行**（web / server / server で触るファイルが重ならない）
2. F-001 マージ後に F-004 と F-006 を並行。F-002 マージ後に F-005。F-003 と F-006 のマージ後に F-007。最後に F-008
3. **Opus の読み取り専用レビュー**: F-003（push 先の制限・引数・認証情報の漏れ・競合）、F-005（承認で PTY へ流す内容）
4. F-001・F-004〜F-007 は `needs-human-review`（見た目は人間が最終確認）
5. 完了したら #20 と各子 Issue へのコメント文面を `PROGRESS.md` に用意する（投稿・クローズは人間）

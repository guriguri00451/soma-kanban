# PROGRESS

| 日時 | タスク | 担当 | 段階 | 結果 | メモ |
|---|---|---|---|---|---|
| 2026-11-22 | T-001 モノレポの土台 | Sonnet | 第1段階 | completed | typecheck/test/build を指示役が再実行して通過。外部URLなし。`orch/v1` にマージ済み（c51be78）。worktree は片付け済み |
| 2026-11-22 | T-002 共有の型と API 契約 | Sonnet | 第1段階 | completed | typecheck/test(57件)/build を再実行して通過。契約の中身も読んで確認。決定: `play:ready` → `play:state`、PlayState のフィールドは `status`、差し戻しは `POST /api/annotations`（mediaId は body）。`orch/v1` にマージ済み |
| 2026-11-22 | T-003 Store | Sonnet | 第1段階 | completed | typecheck/test(22件)/build を再実行して通過。SQL はプレースホルダのみであることを確認。決定: `tasks.move` の order は「移動先列での挿入位置（範囲外は端に丸める）」、`sessions.preset_id` は履歴保持のため FK なし、`media.session_id` と `projects.rootId` は削除時 SET NULL。`orch/v1` にマージ済み |
| 2026-11-22 | T-011 webクライアントとストア | Sonnet | 第1段階 | completed | typecheck/test(35件)/build を再実行して通過。質問2件に回答: ID は client 側で encodeURIComponent、HTTP メソッド表を docs/architecture.md に確定。`aggregateStatus` は starting=running、orphaned=failed 扱い。`orch/v1` にマージ済み |
| 2026-11-22 | T-004 セキュリティとHTTP骨組み | Sonnet | 第1段階 | 判定通過・Opusレビュー待ち | typecheck/test(54件)/build を再実行して通過。実起動で 401/403/404/Cookie属性/CSP を確認。**マージはレビュー後** |
| 2026-11-22 | T-008 PlayService | Sonnet | 第1段階 | completed | typecheck/test(40件)/build を再実行して通過。固定待ちなし、子プロセスの環境から `SOMA_*` を除外していることを確認。`execFile` ではなく `spawn`（detached）を使用（出力を逐次読むため。どちらもシェル非経由）。`orch/v1` にマージ済み |
| 2026-11-22 | T-004 セキュリティレビュー | Opus | 最終レビュー | **要修正（high 1 / medium 1 / low 3）** | high: Cookie がポートで分離されず、Play の dev server など同じ 127.0.0.1 の別ポートに送られる。→ Cookie をやめ、Bearer＋1回限りの起動コード＋WS チケットに変更する。T-004 を差し戻し（エスカレーション1回目）。他の観点（回避パス、Host/Origin 偽装、トラバーサル）は再現済みで問題なし |
| 2026-11-22 | T-005 ProjectScanner/WorktreeService | Sonnet | 第1段階 | completed | typecheck/test(68件)/build を再実行して通過。git は `execFile` のみ、`remove` は `.soma-worktrees` 配下か `realpath` で確認。`orch/v1` にマージ済み |
| 2026-11-22 | T-004 fix1（Cookie→Bearer・起動コード・WSチケット） | Sonnet | 第1段階 | 判定通過・Opus再レビュー待ち | typecheck/test(103件)/build を再実行して通過。実起動で、Cookie不可・起動コード再利用401・回避パス401・Upgrade 400・ヘッダを確認。**マージはレビュー後** |
| 2026-11-22 | T-006 SessionManager | Sonnet | 第1段階 | 判定通過・Opusレビュー待ち | typecheck/test(58件)/build を再実行して通過（shared を先にビルドした場合）。shared の dist が無いとテストが落ちるため fix1（pretest で自動ビルド）を依頼。**マージはレビュー後** |
| 2026-11-22 | 決定 | 指示役 | - | - | 今後 `<img>`/`<video>` は Bearer を付けられないため、メディアは fetch→blob URL で表示する（T-015 の指示に入れる）。T-011 に認証（起動コードの交換・Bearer・WSチケット）を足す fix タスクが必要（T-004 マージ後） |
| 2026-11-22 | T-004 fix1 再レビュー | Opus | 最終レビュー | OK（low 3） | 本文サイズ上限なし→fix2 で対応 / 「フラグメントは履歴に残らない」は誤り→docs訂正＋web側で replaceState / 起動コードが open の argv に載る→許容（1回限り・120秒）。他の観点は再現済みで問題なし |
| 2026-11-22 | T-006 レビュー | Opus | 最終レビュー | **要修正（medium 3 / low 4）** | M1 孫プロセスが残る（実機で再現）、M2 トークンが curl の argv に載る、M3 マスタートークンが子孫に継承される→セッション別の hook トークンに変更。L1 ログ上限、L2 PATH の相対エントリ、L3 shutdown の待ち時間。T-006 fix2（エスカレーション1回目）と T-004 fix2 を並行で依頼 |
| 2026-11-22 | T-004 fix2 | Sonnet | 第1段階 | completed | typecheck/test(143件)/build を最終コミットで再実行して通過。実起動で exchange 2KB→413、API 30MB→413（未認証でも）。HookTokenRegistry（SHA-256 ダイジェスト、`POST /api/hooks/*` のみ）、docs 訂正。T-004 を `orch/v1` にマージ（Opus の再レビューは OK）。マージ後の統合確認も通過 |
| 2026-11-22 | T-006 SessionManager（fix2 込み） | Sonnet | 第1段階 | completed | typecheck/test(77件)/build を再実行して通過。全体テストを2回回して、プロセスが残らないことを確認。hooks の command は curl の argv にトークンを出さず `-o /dev/null`。`orch/v1` にマージ済み（統合テスト198件） |
| 2026-11-22 | T-011b web認証 | Sonnet | 第1段階 | completed | typecheck/test(57件)/build を再実行して通過。`replaceState` が交換の `await` より前、`credentials` 残りなし。`orch/v1` にマージ済み |
| 2026-11-22 | T-012 ボードUI | Sonnet | 第1段階→第2段階 | **needs-human-review** | typecheck/test(112件)/build 通過、本番ビルドにモックなし、色の直書きなし。第2段階: 1280px/1920px（ヘッドレス Chrome）と Orca 内蔵ブラウザ（969px）で確認。崩れ・はみ出しなし、長い日本語/英数字タイトルは折り返し、状態バッジは文字でも区別できる。`orch/v1` にマージ済み。統合テスト: server198/web134/shared57。確認ページ: `npm run dev -w @soma-kanban/web` → `http://localhost:5173/?mock`（※Vite は localhost のみ待ち受け） |
| 2026-11-22 | 申し送り | 指示役 | - | - | 開発時に実サーバと繋ぐ場合、Vite の proxy 経由だと Host が `localhost:5173` になり T-004 の Host/Origin 検証で 403 になる。T-016 で、dev 用の許可オリジン（環境変数）と proxy 設定を扱う。T-011 の `tasks.move` は移動したカード以外の order を返さないため、Board は成功後に `tasks.load()` している |
| 2026-11-22 | T-007 状態判定と通知 | Sonnet | 第1段階 | completed | typecheck/test(server234/web134/shared64)/build を再実行して通過。osascript は `execFile` の配列・制御文字を空白化・`\` と `"` をエスケープ。手動優先は「次の1回の変化では動かさず、フラグを戻す」。shared に `aggregateSessionStatus` を追加（web 側の同名関数は T-016 で置き換える）。`orch/v1` にマージ済み |
| 2026-11-22 | T-013 ターミナルUI | Sonnet | 第1段階→第2段階 | **needs-human-review** | typecheck/test(190件)/build 通過、本番ビルドにモックなし、色の直書きなし、xterm のアドオンは addon-fit のみ。第2段階: 1280px のヘッドレス Chrome と内蔵ブラウザの 2×2 グリッドで確認（ANSI 16色・日本語・長い行・タブの状態バッジ）。狭いペインで「再起動」が2行に割れる問題を fix で解消し、再確認済み。`orch/v1` にマージ済み。確認ページ: `http://localhost:5173/?mock&panel=terminal`。申し送り: 再接続時にサーバへ `subscribe` が二重に届く→T-010 で冪等にする |
| 2026-11-22 | T-009 レビュー（撮影・取り込み・差し戻し） | Sonnet | 第1段階 | 判定通過・Opusレビュー待ち | typecheck/test(250件、Chromium 撮影テスト込み)/build 通過。**マージはレビュー後** |
| 2026-11-22 | T-014 Playプレビューと通知UI | Sonnet | 第1段階→第2段階 | **needs-human-review** | typecheck/test(web278・統合 server234/shared64)/build 通過、本番ビルドにモックなし、色の直書きなし。T-013 との衝突（main.ts・mock-api.ts）はワーカーに解消を依頼して再検証。第2段階: ヘッドレス Chrome 1280px（停止中・通知のベルとバッジ）、内蔵ブラウザ（起動→iframe にモックのゲームが動作。ゲームが `window.top` へ遷移を試みて SecurityError でブロックされることを確認＝sandbox が効いている）。`orch/v1` にマージ済み。確認ページ: `?mock&panel=play`（失敗するタスクも切り替え可）、`?mock&notify`。**気づいた点**: 通知設定（`NotifySettings`）のボタン・チェックボックス・スライダーがブラウザ標準の素の見た目で、他のパネルと揃っていない（見た目の最終判断は人間。直すなら fix タスク）。macOS 通知は常に有効（切り替えのAPIが無い）。▶ の失敗理由は固定文言（サーバが失敗理由を返せるようになったら表示する） |
| 2026-11-22 | T-009 セキュリティレビュー | Opus | 最終レビュー | **要修正（high 5 / medium 3 / low 5）** | H1 リダイレクトで遮断をすり抜け（再現）、H2 WebRTC の UDP が遮断を通らない（再現）、H3 Chromium が `--no-sandbox`（確認）、H4 `.soma` が symlink のとき外を監視（再現）、H5 ハードリンクで外のファイルがコピーされる（再現）。M1 重複取り込み・容量上限なし、M2 watch/unwatch の競合、M3 feedback の symlink。L1〜L5。テストが1度だけ不安定との報告もあり、連続5回の確認を必須にした。T-009 fix1（エスカレーション1回目）を依頼 |
| 2026-11-22 | T-015 レビューギャラリーと赤ペン | Sonnet | 第1段階→第2段階 | **needs-human-review** | typecheck/test(web371・統合 server234/shared64)/build 通過、本番ビルドにモックなし、`<img>`/`<video>` に API 直リンクなし（blob URL）、色の直書きなし（ペン色は palette.ts）。T-013・T-014 との衝突（main.ts）はワーカーに解消を依頼して再検証。途中で使用量の上限・ネットワーク断により中断・再開あり。第2段階（内蔵ブラウザで実操作）: ギャラリー、動画のフレーム選択→書き込み、矩形・矢印・ペンが狙った位置（元画像の座標）に描画される、コメント入力→送信→「送りました。カードを In Progress に戻しました」・送信済み件数の増加を確認。確認ページ: `http://localhost:5173/?mock&panel=review`。**注意**: ポインタ操作はスクリプトで流し込んで確認（実際のマウス操作の「描き心地」は未確認）。テキストツールとタッチ操作は人間の確認が必要 |
| 2026-11-22 | T-009 fix1〜fix2（テストの決定化まで） | Sonnet | 第1段階 | 判定通過・Opus再レビュー中 | 指摘 high5/medium3/low5 を実装し、不安定だったテストを根本から直した（原因: 本物は `pty.ts` の kill が macOS で EPERM を返す件と、watcher テストが偽タイマーと実 I/O を混ぜていた件。ハードリンクのテストの「1」はタイマー数で穴ではなかった。`fs.watch` の取りこぼし対策に5秒ごとの再走査を追加）。コーディネーターが watcher.test.ts を30回連続・server 全体を6回連続（320件）で再確認、失敗0。**マージは再レビュー後** |
| 2026-11-22 | T-010 分割 | 指示役 | - | - | 1タスク30分に収まらないため T-010a（REST）/ T-010b（WebSocket）/ T-010c（メディア・差し戻し・撮影の結線）に分割 |
| 2026-11-22 | T-010a サービスの束ねと REST | Sonnet | 第1段階 | completed | typecheck/test(367件、連続3回)/build 通過。実サーバで縦の一本道を確認: プロジェクト登録→worktree 付きタスク作成→セッション起動→ログ→終了でカードが Review へ自動移動。エラー（不正JSON/空タイトル/不正order/SOMA_ env/存在しないID/パストラバーサル/認証なし）が 400/404/401 で、スタック・パスなし。SIGTERM で約0秒で終了・子プロセス残りなし。`orch/v1` にマージ済み。申し送り（`.soma/` の除外の未結線、`mkdir -p` の symlink、onError の位置）を PLAN の T-010c に記録 |
| 2026-11-22 | T-009 再レビュー | Opus | 最終レビュー（2回目） | **要修正（high 1 / medium 2 / low 6）** | 前回の H1・H2・H3・H5・M1・M2 は突破できず（塞がっている）。残り: [high] `route.fetch` が本文を全部メモリに読む→終わらない応答で 1.6 秒に RSS 2.5GB（再現）、[medium] `.soma` の差し替え競合で H4 を再突破（外のファイルが 40 秒でコピーされた）、[medium] 同様に M3 を再突破（PNG が外に作られる）。直し方は PLAN.md の再開メモに記録。Sonnet は2回続けて同じ種類の穴（パスの再解決の隙）を残したため、方針は Opus の調査結果に従って最終依頼する。**ユーザーの指示（一旦止める）のため、修正依頼は未発行** |
| 2026-11-22 | T-010b WebSocket | Sonnet | 第1段階 | completed | typecheck/test/build 通過。統合（EPERM の修正を cherry-pick 後）で server 413 件を5回連続で失敗0。**実サーバに本物の `ws` クライアントで接続して15項目を確認**: 認証（使用済み/なし/Origin なし/不正 Origin/`/ws` 以外を拒否）、二重 subscribe で replay が重複しない、`pty:input` のエコー、途中参加の replay、購読していないクライアントに `pty:data` が届かない、`task:moved` の全体配信、不正メッセージ10回で 1008（内容はログに出ない）、SIGTERM で 1001・0.1秒で終了・プロセス残りなし。`orch/v1` にマージ済み。ワーカーの指摘: 既定 maxPayload 1MiB だと 1MB 超の `pty:input` は JSON の包みで 1009 切断になる（`maxPayloadBytes` をオプション化）、`pty.ts` の EPERM 競合（→ cherry-pick で解消） |
| 2026-11-22 | `pty.ts` の EPERM 修正を先に取り込み | 指示役 | - | - | T-009 のブランチにあった `7f2f814`（`pty.ts`＋`pty.test.ts` のみ）を `orch/v1` へ cherry-pick（`ef11e7e`）。T-010b のワーカーが報告した「負荷次第で稀に落ちる」を解消。T-009 本体は Opus の再レビューで要修正のため未マージ |
| 2026-11-22 | **一時停止** | 指示役 | - | - | ユーザーの指示で、T-010b の判定・マージまでで停止。T-009 の修正（fix3）・T-010c・T-016 は未着手。再開は PLAN.md の「再開メモ」から |
| 2026-11-26 | T-009 fix3 | Sonnet | 第1段階 | 判定通過 | 再実行: typecheck/test(server507/web371/shared64)/build 通過、server 6連続・watcher 30連続で失敗0。orch/v1 取り込み時の package.json/lockfile 衝突（playwright-core と ws の両方を残す）はワーカーが解消 |
| 2026-11-26 | T-009 再々レビュー | Opus | 最終レビュー（3回目） | 要修正（medium 1 / low 3） | 入れ替え攻撃（180秒・62万/138万回）で外への取り込み・作成0件、単発の無限chunked・Worker/SharedWorker 経由の漏れも0件。残り: [medium] 全体のバイト予算が無く並列 fetch で RSS 増（60本で1.2GB）。low: safe-open の未対応OS、feedback のエラー包み。low⑤ ensureSomaExcluded は症状を再現済みだが実害小（固定文字列の追記のみ）→ 別タスク。**人間の承認で4回上限の例外として fix4 を Sonnet に依頼** |
| 2026-11-26 | T-009 fix4 と再レビュー | Sonnet/Opus | 第1段階・最終レビュー | **completed（条件付きマージ）** | fix4 再実行: server513/web371/shared64、server 6連続・watcher 30連続で失敗0。Opus: 無限chunked 200本並列で RSS 頭打ち（324MB）、入れ替え攻撃20万回超で漏れ0、解放漏れ・デッドロックなし。残り medium 2件（予算が RSS 上限でない／大きい正常ファイルの並列で共倒れ）は**ユーザー承認で後回し**（PLAN.md に記録）。`orch/v1` にマージ（e96d494）、統合テスト通過 |
| 2026-11-26 | T-005 fix（ensureSomaExcluded の gitdir 検証） | Sonnet | 第1段階 | completed | 再実行: server518 通過、git 10連続0失敗。5連続中1回だけ別のテスト（負荷時のタイムアウト系）が落ちたが単独では再現せず。`orch/v1` にマージ |
| 2026-11-26 | T-010c メディア・差し戻しルートと結線 | Sonnet | 第1段階→Opusレビュー | completed | 統合後 typecheck/build 通過、server542 を6連続で失敗0。`app.ts` の CSP は完全一致 `sandbox` だけ上書きしない（security テスト2件追加）。Opus: OK（high なし）。medium 1・low 3 は fix5 にまとめる（PLAN.md）。`orch/v1` にマージ（03cf7f8） |
| 2026-11-26 | T-016a パネルの結線と dev の実サーバ接続 | Sonnet | 第1段階→第2段階→Opusレビュー | **needs-human-review** | 統合後 typecheck/build 通過、test(server560/web373/shared64)。server 全体の5連続中1回だけ2件落ちたが、その後の8連続・CPU 負荷下6連続では再現せず（落ちたテスト名は取れず）。本番ビルドにモック・dev の抜け道なし。実サーバで起動コード交換→プロジェクト登録→タスク作成→セッション→ターミナル出力まで確認、コンソールエラーなし。Opus: OK（low 2件・dev のみ）。`orch/v1` にマージ（7b197d4）。見た目の注意: 1280px でパネルを開くとボードが約340pxに押し込まれる |
| 2026-11-26 | T-016b E2E | Sonnet | 第1段階 | completed | 途中で API エラーにより停止→再開。再実行: typecheck/test(server560/web373/shared64)/build 通過、`npm run e2e` 3連続成功・プロセス残りなし（見えたプロセスは Opus レビュー用）。`orch/v1` にマージ（781067f）、統合後も通過。所見2件: Board の dragOverride が古いまま残る（fix-board-drag を依頼）／セッション終了後の差し戻しに送り先が無い（ユーザー決定: 同じプリセットで新セッションを起動して送る → T-017） |
| 2026-11-26 | fix5 | Sonnet | 第1段階 | 判定通過・Opusレビュー中 | 再実行: server553/web371/shared64、server 6連続0失敗。ワーカー報告では watcher.test の入れ替えテストが負荷で1回落ちた（未変更箇所・単独10連続は失敗0）。これまでの「server 全体の連続実行で1回だけ落ちる」の正体の可能性が高い→全部マージ後に静かな状態で調べる |
| 2026-11-26 | fix5 | Sonnet/Opus | 第1段階・最終レビュー | completed | Opus: OK（review-dir の low のみ・既知の制限に記録）。`orch/v1` にマージ |
| 2026-11-26 | fix-board-drag | Sonnet | 第1段階 | completed | 原因: 移動先の finalize で解除した dragOverride を、移動元の droppedIntoAnother の finalize が再設定していた。再現テスト3件追加。統合後 web376・board 5連続0失敗。`orch/v1` にマージ（cb8e9b6）。統合: server571 を6連続0失敗、`npm run e2e` 成功 |
| 2026-11-26 | T-017 差し戻しでセッションを自動起動 | Sonnet/Opus | 第1段階・最終レビュー | completed | Opus: medium 1件（並行リクエストが `launching` を見ず起動直後のセッションに入力が届く／起動直後 exit で201になる）→ 修正、旧実装で落ちる回帰テスト2件を追加。再実行: server579 を6連続0失敗、e2e 3連続成功。low 3件は PLAN.md に記録。`orch/v1` にマージ。ワーカー側で server 全体の連続実行中に play.test・capture.test が各1件落ちたが、再実行・単独では再現せず（負荷依存の不安定さとして、静かな状態で調べる） |
| 2026-11-26 | **停止（実装完了）** | 指示役 | - | - | T-001〜T-017 すべて `orch/v1` にマージ済み。最終統合: server579 / web376 / shared64、`npm run e2e` 成功、静かな状態で server 15連続0失敗。人間の確認待ち: T-012〜T-016a の見た目・操作感。blocked なし |

## v1.1 AIタスクチャット（Run run_37c229096d26 / 統合 orch/ai-task-chat）
| 日時 | タスク | 担当 | 段階 | 結果 | メモ |
|---|---|---|---|---|---|
| 2026-11-27 | C-001 共有の契約 | Sonnet | 第1段階 | completed | typecheck / shared 108 tests を自分で再実行。`8aad672` でマージ |
| 2026-11-27 | C-002 AI実行器 | Sonnet | 第1段階 + Opus | 要修正 | 統合にはマージ済みだが **Opus レビューで high 2 / medium 3**。①`--restricted --strict-mcp-config --permission-prompts none --no-session-persistence` が無く、リポジトリの hooks が実行され Read が外を読める ②codex/gemini は未確認のため非対応に ③正常終了でも孫を止める ④相対パスの command を拒否。→ C-002-fix1 で修正中。**修正が入るまで C-004 以降を main に出さない** |
| 2026-11-27 | C-003 概要・ロール | Sonnet | 第1段階 | completed | server 653 / web 383 / shared 108 を自分で再実行 |
| 2026-11-27 | C-005 チャットUI | Sonnet | 第1段階→人間 | completed | web 383 通過。人間が見た目を確認してOK（2026-11-29）|
| 備考 | | | | | `worker-start --run` は consumer_fenced で拒否される。`--run` を省略すると run_37c229096d26 に紐づく。報告は両方の Run を確認する |
| 2026-11-29 | C-002-fix1 | Sonnet | 第1段階 | completed | runner に隔離フラグ・codex/gemini 非対応・孫の kill・相対パス拒否。実機で hooks が動かないことを確認（claude 2.1.332）。Opus 再レビューは省略（指摘が具体的で実測確認済み） |
| 2026-11-29 | C-004 ルート | Sonnet | 第1段階 | 要修正 | 統合ブランチで `ai.test` の1件が毎回落ちる（概要生成の呼び出しが calls に混ざる）→ C-004-fix2。orch/v1 の新しい変更（Project.isActive 等）が統合ブランチに入った（C-003 のワーカーが orch/v1 を土台にしていたため）。C-005 のテストの isActive 欠落は C-006 で直す |
| 2026-11-29 | C-006 設定のAI | Sonnet | 第1段階 | needs-human-review | web 406 / typecheck 0 エラーを自分で再実行しマージ。isActive の型エラーも解消。見た目は人間が確認（設定→AI、375px/1280px）。スクショ: `/private/tmp/claude-501/-Users-soma-orca-workspaces-soma-kanaban-c-006-settings-4/dabfb1eb-71c1-42df-a819-8a59e858d45a/scratchpad/ai-375.png` ほか |
| 2026-11-29 | 統合の再確認 | 指示役 | 第1段階 | 通過 | `orch/ai-task-chat`（f08ab44）で typecheck 0 エラー・build・test（server704 / web406 / shared108）を自分で再実行。C-007（E2E）を起動 |

## 画像添付（Run run_5d488cef51fd / 統合 orch/v1）
| 日時 | タスク | 担当 | 段階 | 結果 | メモ |
|---|---|---|---|---|---|
| 2026-11-29 | A-2 添付API | Sonnet/Opus | 第1段階・最終レビュー | completed | 1回差し戻し（typecheck の TS2578）。再実行 server760/web414/shared137 通過。Opus: high/medium なし。low: ①chunked 本文はグローバル bodyLimit(25MB)が先に効き route の早期打切りが働かない ②アップロード中にタスク削除すると 500＋空ディレクトリが残る ③fileName の bidi 制御文字。後回し（要対応は fix で）。ワーカー報告ではフレーク（ai/runner.test）1回 |
| 2026-11-29 | A-4 セッションへの画像受け渡し | Sonnet/Opus | 第1段階・最終レビュー | completed（実機確認は人間） | Opus: medium 1（掃除エラーで DELETE が 500）→修正し回帰テスト追加。再実行 server813/web414/shared137 通過。claude のみ対応、他は unsupported_preset。残り low: 共有 .soma/attachments の他タスク先置き(EEXIST再利用)、並行POSTで二重送信。**人間の確認待ち**: 実機 Claude Code が画像を認識するか（手順は docs/attachments-sessions.md） |
| 2026-11-29 | A-4 セッションへの画像受け渡し | Sonnet/Opus | 第1段階・最終レビュー | completed（実機確認は人間） | Opus: medium 1（掃除エラーで DELETE が 500）→修正し回帰テスト追加。統合後 server841/web414/shared137・build 通過（orch 3/5 との services.ts の戻り値の並びの衝突は両方残して解消）。claude のみ対応、他は unsupported_preset。残り low: 共有 .soma/attachments の他タスク先置き(EEXIST再利用)、並行POSTで二重送信。**人間の確認待ち**: 実機 Claude Code が画像を認識するか（docs/attachments-sessions.md） |
| 2026-11-29 | A-3 添付UI | Sonnet | 第1段階→第2段階 | **needs-human-review** | 1回差し戻し（バッジが出ない: AttachmentsStore.load の展開が await より前で並行取得を上書き→修正、取得を同時4件に制限、テスト追加）。統合後 typecheck/test/build 通過。第2段階（Vite のみ・`/?mock`・1280px）: バッジ 1/2/5 枚、編集ダイアログの 5/5 サムネイル・上限メッセージ・削除ボタンを確認。**未確認（人間）**: 375px、拡大表示の操作感、貼り付け/D&D の実操作、アップロード中・エラー表示（`&uploadDelay=3000` / `&uploadFail`）。確認ページ `/?mock` |
| 2026-11-29 | A-5 添付画像の赤ペン編集 | Sonnet | 第1段階 | **needs-human-review** | 再実行 server841/web446/shared137・build・`npm run e2e`（3シナリオ、添付→編集→削除を含む）通過。Annotator に saver モードを追加し UI は複製なし。package/lockfile 差分なし。**人間の確認**: 赤ペン編集の描き心地、375px/1280px、上限(5枚)時の保存無効＋理由表示 |
| 2026-11-29 | **停止（A-2〜A-5 実装完了）** | 指示役 | - | - | 1/5〜5/5 すべて `orch/v1` にマージ済み。blocked なし |

## orchestration 機能（Run run_786bdb0a9e73 / 統合 orch/v1）
| 日時 | タスク | 担当 | 段階 | 結果 | メモ |
|---|---|---|---|---|---|
| 2026-11-29 | orch 1/5 契約・migration | Sonnet | 第1段階 | completed | `orch/v1` に取り込み済み（migration は v4） |
| 2026-11-29 | orch 2/5 AIチャットの親子ドラフト | Sonnet | 第1段階 | completed | server752 / web414 / shared137。`b8ddd61` |
| 2026-11-29 | orch 3/5 orchestration API | Sonnet/Opus | 第1段階・最終レビュー | completed | Opus: high なし・medium 1（衝突以外のmerge失敗で MERGE_HEAD が残る）→修正+回帰テスト。settings API も追加。`presetId` は契約外の任意項目（許容）。low 3件は未対応: presetIdなしの子の上限、firstLine のスペース含むパス、統合worktreeのsymlink。`7d309d4` |
| 2026-11-29 | orch 4/5 coordinator プロンプト同梱 | Sonnet | 第1段階 | completed | 添付機能と auto-run.ts が衝突→ワーカーが解消。**既知の穴**: 子を blocked にする API と、UI の子を Review 列へ動かす手段が無く、プロンプトでは親の記録・報告で扱わせている。`a358ee2` |
| 2026-11-29 | orch 5/5 ボード親子表示・設定UI | Sonnet | 第1段階→第2段階 | **needs-human-review** | 添付UIと衝突→ワーカーが解消。web457。`ade76f1`。確認: `?mock&orch=family|empty|loading|error`、375px/1280px |
| 備考 | | | | | `ai/runner.test.ts`「kills the whole process group on timeout」が単独でも5回に1回ほど落ちる（C-002 由来・今回の変更とは無関係の不安定さ）。要調査 |

## 新 UI（PLAN-new-ui.md / 統合 orch/new-ui）
| 日時 | タスク | 担当 | 段階 | 結果 | メモ |
|---|---|---|---|---|---|
| 2026-12-06 | 実行ループ開始 | 指示役 | - | - | 計画の仮定1〜7は人間が承認（実行ループの開始指示）。判断: 古い `projectTaskChat` ルートは NewTaskDialog のチャットも使うので N-002 では削除せず、N-020 以降で扱う |
| 2026-12-06 | N-001 shared 契約 | Sonnet | 第1段階 | completed | typecheck/test(964+666+299)/build 通過。N-010 は接続断で一度停止→再開依頼 |
| 2026-12-06 | N-010 3列の土台 | Sonnet | 第1段階→第2段階 | **needs-human-review** | typecheck/test/build 通過。`/?mock` 1280px・1920px で横はみ出し・コンソールエラーなし。旧 UI のテスト（App.flow / App.battle / FlowShell / App の一部）を削除（承認済みの一本化の範囲）。新規タスク作成・編集は N-011 / N-012a まで画面に無い |
| 2026-12-06 | 順序の変更 | 指示役 | - | - | N-012a は N-011 の状態判定関数を使うので、N-011 の後にする |
| 2026-12-06 | N-002 相談 AI の履歴・使用量・リセット | Sonnet | 第1段階 | completed | typecheck/test(shared299・web666・server997)/build 通過、server 3回連続で失敗0。実機 `claude -p --output-format json` の形はワーカーが確認。migration v5。e2e のダミー claude は平文出力のままなので N-021 で JSON 化する |
| 2026-12-06 | **仮定1の訂正（人間の確認がほしい）** | 指示役 | - | - | サーバは入力待ちで列を review に移すため「waiting=許可待ち」だとレビュー待ちが出ない。優先順位を done > 許可ダイアログ(permission) > review > todo/in_progress の waiting > in_progress > todo にした。制限: permission は WS の進捗だけなので、再読み込み直後の review 列の許可待ちはレビュー待ちに出る |
| 2026-12-06 | N-013 の質問 | 指示役 | - | - | 親子ドラフトは今の挙動どおり親1件だけ作成（子は表示のみ）。**子の作成を新 UI で対応するかは人間の判断** |
| 2026-12-06 | N-011 タスク一覧 | Sonnet | 第1段階→第2段階 | **needs-human-review** | typecheck/test/build 通過。`/?mock` 1280px で5状態・親子の字下げ・完了の畳みを確認。親子は家族内で最も急ぐ状態のグループに入る。完了行の右端（PR/マージ結果）はデータが無く空。長い件名は行が縦に伸びる |
| 2026-12-06 | N-013 相談 AI | Sonnet | 第1段階→第2段階 | **needs-human-review** | 統合時の衝突は mock-api.ts の登録2行（両方残した）。統合後 shared299・web709・server997・build 通過。`/?mock#/p/p-game/chat` 1280px で送信・使用量・案の表示を確認。**未確認**: 実サーバ（N-002）との接続（最終確認で行う） |
| 2026-12-06 | N-012a の質問（ログ欄） | 人間 | - | - | 開いている間に届いた「いま」の行をためて表示する（開き直すと空） |
| 2026-12-06 | N-012a タスク画面 | Sonnet | 第1段階→第2段階 | **needs-human-review** | typecheck/test(web737)/build 通過。`#/p/p-site/tasks/t/t-5`・`#/p/p-game/tasks/t/t-6` 1280px 確認。ログ欄は開いている間の「いま」の行（人間の判断）。**旧 UI にあって新 UI に無い操作**: タスク削除・列の手動移動・セッション停止/追加/分割・Play・親の子一覧（人間の判断待ち） |
| 2026-12-06 | N-003 最終レビュー | Opus | 最終レビュー | OK（high なし、medium 4） | ①相対 core.hooksPath だとタスクブランチの hook がサーバ権限で動く ②メインのチェックアウトが base を開いていると merge が常に blocked ③大きいリポジトリで一時 worktree が 60 秒超 ④preview で衝突が分からない。①③④は merge-tree/commit-tree 方式で解消できる。②は仕様の判断待ち。**N-003 は未マージ** |
| 2026-12-06 | 人間の決定 | 人間 | - | - | ① merge: base 使用中はリモートだけ更新 ② merge は hook を動かさない方式 ③ 新 UI に Play・タスク削除・セッション停止/追加を足す（N-012d）。手動の状態変更・分割表示・子一覧は足さない。**PR 経路の pre-push hook の穴は今回対象外で残る** |
| 2026-12-06 | N-003-fix1 | Sonnet | - | dispatched | 元の N-003 ワーカーに依頼。完了後 Opus 再レビュー |
| 2026-12-06 | N-012b の質問（指示の履歴） | 指示役 | - | - | 読み出し API が無いので、承認済みの仮定2に沿って GET /api/tasks/:id/annotations を N-012b に追加（範囲拡大） |
| 2026-12-06 | N-012b レビュー画面 | Sonnet | 第1段階→第2段階 | **needs-human-review** | typecheck/test(server1001・web744)/build 通過。`#/p/p-site/tasks/t/t-7` 1280px で成果物・OK・差し戻し欄と履歴を確認。GET /api/tasks/:id/annotations を追加。**制約**: 差し戻しは画像の添付が必須（文章だけは不可、旧 UI と同じ API）、複数添付は1枚ずつ別の指示になる、履歴は差し戻し API で送った分だけ。実サーバ・実エージェントは未確認 |
| 2026-12-06 | 人間の決定 | 人間 | - | - | 文章だけの差し戻しを足す（N-012e。N-003 のマージ後、Opus レビュー対象） |
| 2026-12-06 | 人間の決定 | 人間 | - | - | タスク削除はサーバも直す（N-004: セッション停止→worktree 削除の順）。UI は実行中でも削除可、確認文に消えるもの/残るものを明記 |
| 2026-12-06 | N-003 再レビュー | Opus | 最終レビュー | 要修正（medium 1） | 未追跡 .gitattributes で衝突が消える/merge driver が動く→ N-003-fix2（--attr-source）を依頼。**別件の low（今回未対応・PR モードも同じ）**: リポジトリ設定を書き換えられると uploadpack/receivepack/sshCommand などで任意コマンドが動く |
| 2026-12-06 | N-012d | Sonnet | - | fix1 依頼 | 削除の確認文を N-004 後の挙動に合わせる |
| 2026-12-06 | N-012d 第2段階 | 指示役 | 第2段階 | 差し戻し | 第1段階は通過（web762）。長いブランチ名で「削除」ボタンが2行に折れる → fix2 依頼。確認文の表示は OK |
| 2026-12-06 | N-003 完了処理 merge/PR | Sonnet/Opus | 第1段階・最終レビュー | completed | fix2 の差分は指示役が確認（回帰テストは修正前に失敗）、3回目の Opus は省略。統合の衝突は repos.ts の型 import（両方残した）。server1026・3回連続0失敗。git 2.43 以上が必要。**残る既知のリスク**: $GIT_DIR/info/attributes・core.attributesFile・リモート設定を書き換えられる場合のコマンド実行（PR モードも同様）、PR モードの pre-push |
| 2026-12-06 | 負荷依存テスト | - | - | - | media.test.ts の並行差し戻し（225行、sessions 3件）が1回だけ失敗（N-003 のワーカー）。再発したら調査 |
| 2026-12-06 | N-004 削除の順序 | Sonnet/Opus | 第1段階・最終レビュー | completed | server1035 を3回0失敗。Opus: high なし。残り: **POST /api/worktrees/cleanup と孤児掃除が status.showUntrackedFiles=no だと未追跡ファイルごと消す（以前からの問題・再現済み）**、Play は停止タイムアウトを検知できない、locked/submodule は停止後に拒否 |
| 2026-12-06 | N-012d 最終レビュー | Opus | 最終レビュー | 要修正（文言） | 削除ダイアログの注記を直す fix3 を依頼 |
| 2026-12-07 | N-012d Play・削除・停止/追加 | Sonnet/Opus | 第1〜2段階・最終レビュー | **needs-human-review** | 文言修正後、N-004 統合で server1035・web762 通過。`#/p/p-game/tasks/t/t-6` 1280px で見出し・削除ダイアログを確認 |
| 2026-12-07 | N-012c 完了処理 merge/PR・設定 | Sonnet | 第1段階→第2段階 | **needs-human-review** | 統合後 shared302・web775・server1035・build 通過（1回目は既知の不安定な runner.test.ts のタイムアウトで1件失敗、再実行で0）。`?mock&finish=ok/merge/merge-blocked/mismatch#/p/p-site/tasks/t/t-7` 1280px で横はみ出し・コンソールエラーなし。**制約**: PR URL・マージ結果はサーバに保存されず、再読み込み後は「完了しました」だけ。範囲外の最小変更: App.svelte（モックの import）・ProjectPane（見出しのモード表示）・DoneBody/ReviewBody |
| 2026-12-07 | N-005 worktree 整理の未追跡ファイル | Sonnet | 第1段階 | 通過→Opus レビュー中 | 指示役が実行: typecheck/test(shared302・web744・server1040)/build 通過、server 3回連続0失敗。`3422c8d`（未マージ） |
| 2026-12-07 | N-012e 文章だけの差し戻し | Sonnet | 第1段階 | 通過→Opus レビュー中 | 指示役が実行: shared302・web748・server1046・build 通過、server 3回連続0失敗。client.ts に1メソッド追加（範囲外の最小変更）。`1dc601d`（未マージ）。両ワーカーとも途中で ENOTFOUND（ネットワーク断）で一度停止→再開 |
| 備考 | | | | | 指示役のセッションが Run に結び付いておらず worker_done で起こされなかった → `run-use --id run_3798f07154ba` で復旧 |
| 2026-12-07 | N-005 最終レビュー | Opus | 最終レビュー | OK（high なし、medium 2） | ①確認〜削除の間に作られた未追跡ファイルが消える→fix1（-c status.showUntrackedFiles=normal）②ignored（.env など）は確認なしで消える＝**人間の判断待ち**。low: detached HEAD のコミット喪失・info/exclude ですり抜け（人間の判断待ち）、skipped に git の stderr が出る→fix1 |
| 2026-12-07 | N-012e 文章だけの差し戻し | Sonnet/Opus | 第1〜2段階・最終レビュー | **needs-human-review** | Opus: OK（high なし）。medium 1 は既存と同じ挙動（許可ダイアログ待ちのセッションにも送るので末尾の CR で既定の選択肢が確定しうる。画像つき経路も同じ）。low: DB の文章と送った文章の差・記録失敗時の二重送信・履歴の並び順。統合の衝突は mock-api.ts の登録行（両方残した）。統合後 server1055（3回0失敗）・web779・shared302・build 通過。`#/p/p-site/tasks/t/t-7` 1280px で文章だけ送信→実行中に戻るのを確認 |
| 2026-12-07 | N-005 worktree 整理の未追跡ファイル | Sonnet/Opus | 第1段階・最終レビュー | completed | fix1（-c status.showUntrackedFiles=normal、skipped は固定文言のみ）を指示役が差分確認。統合後 server1062 を3回連続0失敗（その前の1回は既知の runner.test.ts と auto-run.test.ts:117 が負荷で失敗）・web779・build 通過。**人間の判断待ち**: ignored ファイル（.env 等）は確認なしで消える／detached HEAD のコミット喪失／info/exclude ですり抜け |
| 2026-12-07 | worktree 片付け | 指示役 | - | - | newui-n003・n004・n005 を削除（completed・マージ済み・クリーン）。ブランチは残す |
| 2026-12-07 | 人間の決定 | 人間 | - | - | ignored ファイル（.env 等）は worktree 削除で消える仕様のまま。代わりにメインのチェックアウトから共有する仕組みを足す → Issue #28 |
| 2026-12-07 | Issue 作成 | 指示役 | - | - | #28 .env の共有、#29 dev 再起動でタブが増える・401（自動で開く機能は既にあったので内容を直した） |

## Issue #28 / #29（Issue 番号指定モード。統合ブランチは作らず Issue ごとのブランチ。土台は orch/new-ui）
| 日時 | タスク | 担当 | 段階 | 結果 | メモ |
|---|---|---|---|---|---|
| 2026-12-07 | 人間の決定 | 人間 | - | - | #28: symlink で共有・既定は `.env` だけ・新しく作る worktree だけ。#29: 案 A・B・C を全部（C は Opus に先に設計させる） |
| 2026-12-07 | I28-01 .env の symlink 共有 | Sonnet | - | dispatched | worktree issue-28-env-share。migration v8（作るだけ）。Opus レビュー対象（秘密情報・symlink） |
| 2026-12-07 | I29 設計 | Opus | - | dispatched | worktree issue-29-dev-auth。A・B・C の方式と、C を安全に作れるかの判定。その後 Sonnet が実装→Opus レビュー |
| 2026-12-07 | I28-01 の質問 | 指示役 | - | - | worktree.create の呼び出し元（tasks.ts・sessions/orchestration.ts）に sharedFiles を1行ずつ足すのを許可（範囲拡大・最小限） |
| 2026-12-07 | I29 設計 | Opus | 設計 | 完了 | `docs/reviews/issue-29-dev-auth-design.md`（0264ae7）。A: dev スクリプトが乱数の run ID を渡し 2回目以降は open しない。B: トークン本体でなくダイジェストだけを `<home>/dev-auth/state.json`（0600・O_NOFOLLOW・所有者確認）に保存、run 変更と12時間で失効、本番は無効。C: 新しい経路は作らず、open で開いたタブが入れたトークンを古いタブが storage イベントで拾って reload（clear の競合修正が必須）。**範囲外**: 5173 を他プロセスが先に取ると起動コードがそこへ渡る |
| 2026-12-07 | I29-S サーバ（A+B） | Sonnet | - | dispatched | worktree issue-29-dev-auth |
| 2026-12-07 | I29-W web（C+案内文） | Sonnet | - | dispatched | worktree issue-29-dev-auth-web。終わったら指示役が issue-29-dev-auth へマージ→Opus レビュー |
| 2026-12-07 | I28-01 .env の symlink 共有 | Sonnet | 第1段階 | 通過→Opus レビュー中 | 指示役が実行: shared326・web786・server1086・build 通過、server 3回連続0失敗（その前に既知の runner.test.ts が負荷で1回失敗）。`01877ab`。**気になる点**: git に worktree 専用の exclude が無いため、共有の .git/info/exclude に `/.env` などを追記する（メインのチェックアウトの status からも消える）→ レビューで確認 |
| 2026-12-07 | I29-W web（C+案内文） | Sonnet | - | 報告あり | `fff43a6`。S の完了後に issue-29-dev-auth へマージして第1段階 |
| 2026-12-07 | I28-01 .env の symlink 共有 | Sonnet/Opus | 第1〜2段階・最終レビュー | **needs-human-review** | Opus: OK（high/medium なし、low 4: exclude したパスの通常ファイルは確認をすり抜けて消える／共有 exclude の行がメインの status からも隠して後で消されない／代案: exclude に書かず remove 直前に readlink が一致する symlink だけ unlink／exclude 追記に失敗すると worktree を消せなくなる）。設定画面 `/?mock`→設定 1280px で追加・表示を確認。ブランチ guriguri00451/issue-28-env-share（01877ab）。push・PR はしない |
| 2026-12-07 | I29-S + I29-W | Sonnet | 第1段階 | 通過→Opus レビュー中 | W を issue-29-dev-auth へマージ（衝突なし）。shared302・web799・server1103（3回連続0失敗）・build 通過 |
| 2026-12-07 | I29 dev 認証の引き継ぎ（A+B+C） | Sonnet/Opus | 第1段階・最終レビュー | **needs-human-review** | Opus: OK（high/medium なし）。low: L1 run ID がエージェントの PTY に引き継がれる（manager.ts の buildEnv で落とすのを推奨）／L2 同じ home で dev を2つ同時に動かすと state.json を奪い合う／L3 removeItem だけ失敗する環境での理論上の reload ループ／L4 dev 中のメモリ上のセッションに期限なし／L5 初回起動が失敗すると次の再起動でブラウザが開かない／L6 テスト不足（ディレクトリの symlink・main.ts の分岐）。ブランチ guriguri00451/issue-29-dev-auth。実機確認は人間 |
| 2026-12-07 | 人間の決定 | 人間 | - | - | #28 は Opus 案（exclude をやめ、削除直前に一致する symlink だけ外す）へ → I28-01-fix1。#29 の L1（run ID を PTY に渡さない）を直す → I29-S-fix1。5173 の件は Issue 化 |
| 2026-12-07 | I28-01-fix1 再レビュー | Opus | 最終レビュー | OK（high/medium なし、前回 low 4件は解消） | 残る low: ①メインの元ファイルが消えた・移った後は宙に浮いたリンクのせいでタスクを消せず、エラーから原因が分かりにくい ②再確認〜unlink の間に途中のディレクトリを差し替えられると外のファイルを unlink しうる（窓はごく短く、新しい権限ではない）。3回連続のテストは I29-S-fix1 の完了後に取り直す |
| 2026-12-07 | I28 / I29 第1段階の取り直し | 指示役 | 第1段階 | **条件付き** | 2つとも、typecheck・web・shared・build は毎回通過。server は `src/ai/runner.test.ts`「kills the whole process group on timeout」だけが約3回に1回失敗し、3回連続0失敗を取れなかった（ワーカーがいない状態でも load 約30。base でも以前から同じ失敗）。他の server テストは毎回すべて通過。**条件をゆるめず、人間に扱いを聞く** |
| 2026-12-07 | I29-S-fix1 | Sonnet | - | 差分確認 | bf160e1。buildEnv から SOMA_KANBAN_DEV_RUN_ID を除くだけ（指示役が差分を確認）。テストは上の取り直しに含む |
| 2026-12-08 | I30 5173 の確認 | Opus（直接） | 第1段階 | **needs-human-review** | 案A。#29 の上に guriguri00451/issue-30-dev-port（d31a0d4、push 済み・PR なし）。乱数入りの探り `/api/dev-probe` が Vite の proxy 経由でサーバ自身に届いたときだけ URL を表示・オープン。応答は 401 のまま（公開 API を増やさない）。実機: 通常起動は開く／5173 を別プロセスで塞ぐと URL を出さず理由を表示。typecheck・shared302・web799・server1118・build 通過。server 全体の連続実行は load 25 で無関係の PTY 系（runner・ws/connection・auto-run）が時々落ち、該当ファイルの単体3回は0失敗。既知の限界: 5173 の相手が探りを 4317 へ転送すると見分けられない（同じユーザーのプロセス） |
| 2026-12-08 | I31 赤ペン編集の置き換え・元に戻す | Opus（直接） | 第1〜2段階 | **needs-human-review** | 人間の決定: 案A（元＋編集後の2ファイル）・再編集は編集後に重ねる・送信後の置き換えは送り直さない。guriguri00451/issue-31-attachment-replace（5750b7b、push・PR なし）。`PUT/DELETE /api/tasks/:id/attachments/:attachmentId/edited`。作業ディレクトリのコピー名は版ごと（`<id>-edited-<版>.png`）で、前の版を渡していたときだけ差し替え。未保存の添付も元画像を持ち、作成後は元→置き換えの順で送る。上限ちょうどでも編集できる（Annotator の blockedReason は使い道が無くなったので削除）。typecheck・shared302・web795・server1077（3回連続0失敗）・build 通過。`/?mock#/p/p-game/tasks/t/t-4` の編集ダイアログ 1280/375px で「編集済み」「元に戻す」を確認（はみ出し・コンソールエラーなし）。**注意**: migration は v9（v8 は #28）。**#28 より先にマージすると v8 が飛ばされる**ので順番を守る。`npm run e2e` は土台でも4本とも旧ボード前提で落ちる（N-021 未着手）ので、e2e の文言だけ直して未実行。**人間の確認**: 描き心地・バッジの見た目、実機エージェントが編集後の画像を読むか |
| 2026-12-08 | 人間の決定 | 人間 | - | - | #28 の扱い（runner.test の不安定さで条件付きだった件）を含め、マージは指示役に任せる。#28 → #31 の順 |
| 2026-12-08 | #28・#31 統合 | 指示役 | 統合 | completed | `orch/new-ui` を初めて push。PR #32（#28）→ #33（#31）の順に orch/new-ui へマージ。衝突は migrations.ts の末尾だけ（v8 と v9 を両方残した）。統合後 typecheck・shared326・web802・server1105・build 通過。server 全体の連続実行は load 約20で `ai/runner.test.ts`・`play/play.test.ts` が1回ずつ落ちた（どちらも変更範囲外。単体では大半が通過）。Issue #28・#31 はクローズ。worktree issue-28-env-share・issue-31-attachment-replace は削除（ブランチは残す）。#29・#30 は未マージ |
| 2026-12-08 | #29・#30 統合 | 指示役 | 統合 | completed | 人間の指示で取り込み。PR #34（#29）→ #35（#30、issue-30-dev-port の d31a0d4）の順に orch/new-ui へマージ。衝突なし。統合後 typecheck・shared326・web822・server1161・build 通過。server 全体3回のうち1回 `ws/connection.test.ts` の backpressure が落ちた（変更範囲外、単体5回は0失敗、load 約15）。Issue #29・#30 はクローズ。worktree issue-29-dev-auth・issue-29-dev-auth-web・issue-30-dev-port は削除（ブランチは残す）。リモートの別案 `issue-30-dev-origin-probe`（a409ab6）は使っていない。**残る人間の確認**: dev 再起動でタブが増えない・古いタブが戻ること（#29 の実機） |
## GitHub Issue / PR 連携（プロジェクト単位の設定）
| 日時 | タスク | 担当 | 結果 | メモ |
|---|---|---|---|---|
| 2026-11-29 | GitHub 連携 | Sonnet | **needs-human-review** | typecheck / test（server885 / web471 / shared160）/ build 通過。gh・git はモック（`createServices({ githubRunners })`）。実 GitHub の確認は人間 |

**メディアの載せ方（決定と理由）**: `gh` に画像アップロードが無いため、作業ブランチにも base にも触れず、専用ブランチ `soma-kanban-media/<taskId 先頭8桁>` へ 1 コミットだけ置き（git の plumbing と一時 index で作業ツリーを触らない）、PR 本文はコミット固定の `blob/<sha>/...?raw=true` で参照する。PR の差分と base を汚さず、マージ後にブランチごと消せる。このブランチだけ強制上書き（再実行で置き直すため）。private リポジトリでは閲覧者が GitHub にログインしていれば表示される想定で **未確認**。載せる対象は赤ペン画像→スクリーンショット等の順で最大8件・合計40MB。

**ネットワーク制限**: 新ルートは `/api/projects/:id/github` と `/api/tasks/:id/github/retry` で、既存の認証・Host/Origin 検証の枠内。外部通信は設定 ON のプロジェクトだけ（設定 OFF では gh / git を一切呼ばないテストあり）。Issue URL は `https://github.com/` のみ受け付け、別リポジトリの Issue は拒否。値つきフラグは `--flag=value` で渡す。

**決めたこと**: Issue は API/画面から作ったタスクだけに作る（orchestration の子には作らない）。PR は親（`parentId` なし）だけ。ブランチの無いタスクは PR 不可でカードにエラー表示。Done 移動は待たせず非同期で実行し、結果は WS `task:updated` で反映。orca の Issue URL 機能はコードを参照できなかったため説明どおりに実装（挙動差があれば調整）。

**人間の確認**: 確認用リポジトリで ①Issue/PR が作られる ②PR 本文に画像が出る（private 含む）③`Closes #n` で Issue が閉じる。設定画面（GitHub 連携）とカードの Issue/PR リンク・エラー・再実行の見た目。

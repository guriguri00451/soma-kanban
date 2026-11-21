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

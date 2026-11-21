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

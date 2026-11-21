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

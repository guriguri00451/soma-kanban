# PROGRESS

| 日時 | タスク | 担当 | 段階 | 結果 | メモ |
|---|---|---|---|---|---|
| 2026-11-22 | T-001 モノレポの土台 | Sonnet | 第1段階 | completed | typecheck/test/build を指示役が再実行して通過。外部URLなし。`orch/v1` にマージ済み（c51be78）。worktree は片付け済み |
| 2026-11-22 | T-002 共有の型と API 契約 | Sonnet | 第1段階 | completed | typecheck/test(57件)/build を再実行して通過。契約の中身も読んで確認。決定: `play:ready` → `play:state`、PlayState のフィールドは `status`、差し戻しは `POST /api/annotations`（mediaId は body）。`orch/v1` にマージ済み |
| 2026-11-22 | T-003 Store | Sonnet | 第1段階 | completed | typecheck/test(22件)/build を再実行して通過。SQL はプレースホルダのみであることを確認。決定: `tasks.move` の order は「移動先列での挿入位置（範囲外は端に丸める）」、`sessions.preset_id` は履歴保持のため FK なし、`media.session_id` と `projects.rootId` は削除時 SET NULL。`orch/v1` にマージ済み |
| 2026-11-22 | T-011 webクライアントとストア | Sonnet | 第1段階 | completed | typecheck/test(35件)/build を再実行して通過。質問2件に回答: ID は client 側で encodeURIComponent、HTTP メソッド表を docs/architecture.md に確定。`aggregateStatus` は starting=running、orphaned=failed 扱い。`orch/v1` にマージ済み |
| 2026-11-22 | T-004 セキュリティとHTTP骨組み | Sonnet | 第1段階 | 判定通過・Opusレビュー待ち | typecheck/test(54件)/build を再実行して通過。実起動で 401/403/404/Cookie属性/CSP を確認。**マージはレビュー後** |

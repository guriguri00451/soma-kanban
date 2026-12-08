# 添付画像をエージェントセッションへ渡す

## 方式

画像ファイルの**絶対パスをプロンプトに含める**。エージェントがパスを見て自分でファイルを読む（Claude Code は Read ツールが画像を読める）。
PTY に画像バイナリや貼り付けシーケンスを流す方式は、端末・バージョン依存が大きいので採らない。

## プリセットごとの対応

判定は `apps/server/src/attachments/prompt.ts` の `supportsImagePathPrompt`（コマンド名の basename）。

| コマンド | 渡す | 備考 |
|---|---|---|
| `claude` | する | パスを書けば Read ツールで読む。作業ディレクトリ外は許可を求められるので、作業ディレクトリ内へコピーして渡す |
| `codex` | しない | `-i/--image` 起動引数で画像を渡せるが、プロンプト内のパスでの受け渡しは未確認 |
| `gemini` | しない | `@パス` 参照で読める可能性があるが、未確認 |
| その他 | しない | 未確認のものは渡さない側に倒す |

対応を増やすときは、実機で認識を確認してから `IMAGE_PATH_PROMPT_COMMANDS` に足す。

## 作業ディレクトリへのコピー

元画像は `~/.soma-kanban/attachments/<taskId>/`（作業ディレクトリの外）。そのままだとエージェントが読むたびに許可を求めるため、
`<cwd>/.soma/attachments/<添付ID>.<png|jpg>` へコピーしてそのパスを渡す（`cwd` は worktree、無ければプロジェクト直下）。

- コピー先のファイル名は添付 ID（サーバ発行の UUID）と mime の拡張子だけ。元のファイル名は使わない
- `.soma/attachments` は 1 要素ずつ lstat で確認して作り（symlink 拒否）、`O_EXCL` + 作業ディレクトリ内固定で書く
- `.soma/` は `ensureSomaExcluded` で git の除外に入れる（失敗しても続行）
- 掃除: 添付の削除（`DELETE /api/tasks/:id/attachments/:attachmentId`）とタスクの削除でコピーも消す。worktree の削除では `.soma` ごと消える
- 1 枚でもコピーに失敗したら、画像は 1 枚も渡さない（足りないまま作業が始まるのを防ぐ）
- 赤ペンで置き換えた添付（`PUT/DELETE /api/tasks/:id/attachments/:attachmentId/edited`）は、渡すのも編集後の画像で、コピー名は `<添付ID>-edited-<版>.png`。
  同じ名前なら中身も同じとしてコピー済みを流用するため、版ごとに名前を変える。
  置き換え・元に戻しのときに前の版のコピーがあれば新しい版に差し替える（無ければ何もしない）。エージェントへ送り直しはしない

## 渡し方

- **自動実行（In Progress へ移動）**: タスクの指示の後ろに画像パスを足し、1 回の入力（末尾の Enter は 1 つ）で送る。2 回に分けると 2 回目が作業中の入力として積まれるため
- **実行中のセッションへ**: `POST /api/sessions/:id/attachments`。応答は `{ delivery }`
  - `{ status: 'delivered', count }`
  - `{ status: 'skipped', reason, message }`（200）。`reason` は `no_attachments` / `unsupported_preset` / `copy_failed` / `unsafe_path`。`message` はそのまま画面に出せる文言（絶対パスは含まない）
  - セッションが実行中でなければ 409 `session_not_running`

プロンプトは固定の英文（`Reference images for this task (...): "<path>" ...`）で始める。`/` `!` `#` で始まるとエージェントの入力欄がコマンドやモード切り替えとして扱うため。

## エスケープ・注入対策

パスは PTY へ文字としてそのまま入力される（シェルは経由しない）。そのため次を含むパスは**直さず拒否**する（`unsafe_path`）。
直したパスは実在せず、エージェントが別のファイルを読みに行くため。

- 制御文字（C0・DEL・C1。ESC・改行・CR を含む）、書式文字（双方向制御・ゼロ幅）、行区切り（U+2028/2029）
- 引用符（`"` `'`）とバッククォート
- 絶対パスでないもの

通常、パスは `<cwd>/.soma/attachments/<UUID>.<ext>` で、問題になるのは `cwd`（ユーザーのプロジェクトのパス）側だけ。

## 実機確認の手順（人間向け）

1. Claude Code のプリセットで、画像（PNG/JPEG）を添付したタスクを作る
2. タスクを In Progress へ移動する。起動後、指示の末尾に `Reference images for this task ...: "<cwd>/.soma/attachments/<id>.png"` が入力されて送信されること
3. エージェントが画像を Read し、内容に言及すること（「画像に何が写っているか」を指示に書くと確かめやすい）
4. セッション中に添付を足した場合は `curl -X POST -H "Authorization: Bearer <token>" http://127.0.0.1:4317/api/sessions/<sessionId>/attachments` で同様に届くこと
5. `git status` に `.soma/` が出ないこと
6. 添付を削除する／タスクを削除すると `.soma/attachments/` のコピーが消えること
7. Codex・Gemini のプリセットでは `reason: "unsupported_preset"` が返り、何も入力されないこと

# アーキテクチャ

```
Browser (Svelte 5 + Vite + TS)
  ├─ Board (D&D)          ── REST  ──┐
  └─ Terminal (xterm.js)  ── WebSocket ┤
                                      ▼
Local server (Node 22, TS)   127.0.0.1:<port>
  ├─ HTTP / WS (Hono + ws)
  ├─ SessionManager ── node-pty ── 各エージェントCLI (cwd = worktree)
  ├─ PlayService    ── 子プロセス (dev server, 割り当てたPORT)
  ├─ CaptureService ── Playwright (headless Chromium)
  ├─ ReviewWatcher  ── <worktree>/.soma/review/ の監視
  ├─ ProjectScanner / WorktreeService (git CLI)
  └─ Store ── node:sqlite ── ~/.soma-kanban/kanban.db
```

## 技術選定

| 領域 | 採用 | 理由 |
|---|---|---|
| フロント | Svelte 5 + Vite + TS | 描画が速く、バンドルが小さく、書く量も少ない |
| D&D | svelte-dnd-action | Svelteで実績がある |
| ターミナル | @xterm/xterm + addon-fit | 標準的な選択肢 |
| サーバ | Hono (@hono/node-server) + ws | 軽量。静的配信とAPIを1プロセスで扱える |
| PTY | node-pty | 対話型CLIを動かすにはPTYが必須 |
| DB | `node:sqlite`（Node 22 標準） | ネイティブ依存を増やさずにオフラインで永続化できる |
| 自動撮影 | Playwright（Chromium） | スクショと動画の録画が標準APIで撮れる。ブラウザ本体（約150MB）は初回セットアップ時に1回だけ取得し、それ以降はオフラインで動く |
| 赤ペン | Canvas 2D の自前実装 | 必要なのはペン・矢印・矩形・テキストだけなので、ライブラリを入れるほどではない |
| モノレポ | npm workspaces（`apps/web`, `apps/server`, `packages/shared`） | 型をフロントとサーバで共有するため。pnpm v10 はインストール時スクリプトを初期設定で止めるため、node-pty のビルドに追加設定が必要になる。npm ならそれが要らない |

`node:sqlite` は Node 22 系だと experimental 扱い。問題が出たら better-sqlite3 に切り替える（Storeを境界にしておけば差し替えが簡単）。

## 起動
- `npm start` → web をビルドしてサーバを起動する。ブラウザは `SOMA_KANBAN_OPEN=1` のときだけ開く（既定では起動 URL をコンソールに出すだけ。エージェントが多数の worktree でサーバを起動してもウィンドウが増えないように）
- 開発時は `npm run dev`（Vite dev server がAPI/WSをサーバへproxy）

## データモデル

```
Project   { id, name, path, source: 'scan'|'manual', rootId? }
ScanRoot  { id, path }
AgentPreset { id, name, command, args[], env{} }
Task      { id, projectId, title, description, column, order, branch?, worktreePath? }
Session   { id, taskId, presetId, status, exitCode?, pid?, startedAt, endedAt? }
SessionLog{ sessionId, seq, chunk }   -- PTY出力を追記していく
PlayConfig{ projectId, command?, readyPattern? }  -- 未設定なら自動で判定する
Media     { id, taskId, sessionId?, kind: 'image'|'video', source: 'capture'|'agent', path, createdAt }
Annotation{ id, mediaId, frameMs?, strokes(JSON), comment, renderedPath, sentAt? }
```

画像・動画のファイル本体は `~/.soma-kanban/media/<taskId>/` に置き、DBにはパスだけ持つ（DBが肥大化するのを防ぐため）。

## セッション管理
- PTYはサーバプロセスが保持する。ブラウザのWSは「購読」するだけなので、切断してもセッションは死なない
- 出力はメモリ上のリングバッファ（直近N KB）に入れて再接続時のリプレイに使い、DBにも追記する
- サーバ再起動時、実行中だったセッションは `orphaned` 扱いにする。PTYは復元できないため、ログだけ残す
- 入力: WSからPTYへそのまま渡す / `resize` もWSで送る

## 状態判定
- 汎用: 最後の出力から `idleMs` 経過したら `waiting`。プロセスが終了したら `exited`
- Claude Code: プリセットが Claude Code のときだけ、起動コマンドに `--settings '<JSON文字列>'` を付けて hooks（`Stop` / `Notification`）を注入する。hooks からは `POST /api/hooks/:event` で通知を受け、ヒューリスティックの判定より優先する
  - `--settings` は既存の設定に上乗せされるだけなので、`~/.claude/settings.json` もリポジトリも書き換えない。普段の Claude Code にも影響しない
  - 制約: ユーザーが `claude` を自作のスクリプトで包んでいて引数を中に渡さない場合は効かない。その場合はヒューリスティックの判定に落ちるだけで、壊れはしない
  - hook から呼ぶスクリプトはサーバが落ちていてもエラーにせず、タイムアウトも短くする。エージェントの動作を止めないため

## API の HTTP メソッド（確定）
パスは `packages/shared/src/api.ts` の `API_PATHS`、型は同ファイルの `*Request` / `*Response`。パスに入れる ID は呼び出し側で `encodeURIComponent` する。

| 操作 | メソッド |
|---|---|
| 一覧・取得（projects / tasks / sessions / presets / media / play / play-config / logs） | GET |
| プロジェクト・ScanRoot・タスク・プリセット・セッションの作成 | POST |
| `projects/rescan`、`tasks/:id/move`、`sessions/:id/stop`、`tasks/:id/play`、`tasks/:id/play/stop`、`annotations`、`annotation-images`、`hooks/:event` | POST |
| タスク・プリセットの更新 | PATCH |
| play-config の更新 | PUT |
| 削除（project / scan-root / task / preset） | DELETE（204） |

## ▶ Play
- ポートは `PORT` 環境変数と `--port` 引数の両方で渡す。Vite は `PORT` を読まないため
- 起動完了の判定: 標準出力に `http://localhost:<port>` が出る、または `readyPattern` にマッチしたら iframe を表示する
- 同じタスクでは同時に1つだけ起動する。▶ を再度押したら再起動する

## レビューと赤ペン
- **自動撮影**: セッションが exited(0) になり、かつ Play 可能なタスクなら、Play を起動して Playwright で開く。スクショ1枚と動画5秒（長さは設定で変更可）を撮り、Media として登録する
- **エージェントによる添付**: セッション起動時に環境変数 `SOMA_REVIEW_DIR=<worktree>/.soma/review` を渡す。そこに置かれた画像・動画を `fs.watch` で取り込む。`.soma/` は worktree の `.git/info/exclude` に追加して、コミットされないようにする
- **差し戻し**: 書き込みを合成したPNGを `<worktree>/.soma/feedback/<id>.png` に書き出し、セッションのPTYに次のようなテキストを送る
  ```
  レビュー指摘: <comment>
  画像: .soma/feedback/<id>.png を確認して修正して
  ```
  Claude Code はファイルパスで渡された画像を読める。それ以外のCLIでも、パスを渡すことは同じ方法でできる
  - 動画の場合は、書き込んだフレームを静止画にして送る（`frameMs` も一緒に記録する）

## Worktree
- 作成先: `<project>/../.soma-worktrees/<project>/<branch>`（リポジトリ内に作るとツールが誤検知しやすいため外に置く）
- タスクがDoneになったら削除を提案する。勝手には消さない
- 共有するファイル（`Project.sharedFiles`、既定 `['.env']`）: 新しく作る worktree にだけ、メインのチェックアウトの通常ファイルへの symlink を作る。外を指すもの・worktree に同名があるものは作らない。worktree を消してもリンクが消えるだけで元は残る
- 共有リンクは未追跡のまま置く（exclude には書かない）。削除前の確認では「symlink で、リンク先がメインの同じ相対パスの実パスと一致する」未追跡だけを除いて判定し、`remove` はそれを外してから `git worktree remove` する。今の `sharedFiles` に依存しないので設定から外したパスの古いリンクも消せ、通常ファイルへの置き換えや別の場所を指すリンクは未追跡として拒否する

## セキュリティ
- `127.0.0.1` のみでbindする。`Host`（`127.0.0.1:<port>` / `localhost:<port>`）と `Origin` を認証より先に検証する（DNS rebinding・CSRF対策）。CORSは許可しない
- **Cookie 認証は使わない**: Cookie はポートで分離されない（RFC 6265 §8.5）ため、`127.0.0.1` の別ポートで動く▶ Playのdev serverなどにも送られ、トークンを読み取られる。`SameSite=Strict` も別ポートを same-site とみなすので防げない
- 資格情報は3種類（＋hook専用）。すべて `Authorization: Bearer` で送る（クエリ・Cookieは見ない）
  1. **マスタートークン**: 起動ごとに生成。テスト用。ブラウザにも、エージェントの子プロセスにも渡さず、どこにも表示しない
  - **hook専用トークン**: セッションごとに発行し（`HookTokenRegistry`、サーバにはSHA-256ダイジェストだけ保持）、`SOMA_KANBAN_TOKEN` として渡す。通るのは `POST /api/hooks/*` のみ。ハンドラは本文の `sessionId` との一致を `isHookRequestForSession` で確認する
  2. **起動コード**: 1回限り・120秒で失効。ブラウザを開くURLのフラグメント `http://127.0.0.1:<port>/#code=<code>` に入れる。フラグメントはサーバにも `Referer` にも送られない（アクセスログに残らない）が、ブラウザの履歴・セッション復元には残るため、web側は読んだ直後に `history.replaceState` で消す。dev では Vite の画面（`5173`）を開くが、そのポートを別のプロセスが先に取っていると起動コードがそこへ渡るため、乱数入りの探り（`/api/dev-probe`、応答はいつも通り 401）が proxy 経由でサーバ自身に届いたときだけ URL を表示する（`SOMA_KANBAN_OPEN=1` ならオープンも）
  3. **セッショントークン**: `POST /api/auth/exchange`（認証不要）で起動コードと交換して得る。サーバはダイジェストだけをメモリに保持し、本番（`NODE_ENV=production`）では保存しないので再起動で全て失効する。dev（ルートの `npm run dev`）だけは、`tsx watch` の再起動をまたぐためダイジェストと期限（12 時間）を `<home>/dev-auth/state.json`（0600）に保存し、`npm run dev` をやり直すと（run ID が変わり）全て捨てる。同じ run の再起動ではブラウザを開き直さない。ブラウザは `localStorage`（オリジン＝ポートごとに分離される）に保存する
- **WS**: ブラウザのWebSocketはヘッダを付けられないため、`POST /api/auth/ws-ticket` で1回限り・30秒のチケットを発行し、接続時に `?ticket=` で渡す。アップグレード時は `Host`・`Origin`（必須）・チケットを検証する
- **既定拒否**: `/api/*` はBearer必須で、認証なしで通すのは `PUBLIC_API_PATHS`（`/api/auth/exchange` のみ）と静的ファイルの `GET`/`HEAD` だけ。APIは必ず `/api` の下に作る。`/API`・`//api`・`%2f` などの表記ゆれも API として扱う
- 本文サイズは認証より前に制限する（`/api/auth/exchange` は1KB、その他は25MB。超えたら413）
- 例外: 画像の本体を受けるルート（添付の POST / 赤ペン置き換えの PUT、`annotation-images`）は上限なし。本文を読むのは認証後のハンドラだけで、ストリームのままディスクへ書く（`UNLIMITED_BODY_ROUTES`）
- 差し戻しの画像は JSON（base64）に載せない。先に `POST /api/annotation-images`（生の PNG）で送って ID を受け取り、`POST /api/annotations` の `renderedImageId` に渡す。送られなかった画像は 1 時間で掃除される
- 全レスポンスに CSP（`frame-ancestors 'none'` など）・`X-Frame-Options: DENY`・`Referrer-Policy: no-referrer`・`nosniff` を付け、`/api/*` は `Cache-Control: no-store`

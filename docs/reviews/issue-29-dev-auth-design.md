# Issue #29 設計: dev の再起動でもタブを使い続ける（案 A・B・C）

土台: `orch/new-ui` を fast-forward 済み（25fa152）。起動コードの仕組み（`docs/architecture.md`「セキュリティ」）は変えない。

## 結論
- **A**: ルートの `npm run dev` が実行ごとにランダムな `SOMA_KANBAN_DEV_RUN_ID` を作って渡す。サーバは `<home>/dev-auth/state.json` に「この run でもう開いたか」を残し、同じ run の 2 回目以降は `open` を呼ばない。
- **B**: 同じファイルに **セッショントークンの SHA-256 ダイジェストだけ** を保存する（トークン本体はディスクに置かない）。run ID が変わったら全部捨てる。本番（`NODE_ENV=production`）では読み書きのコード自体が走らない。
- **C**: **作るべき（ただし新しい受け渡し経路は作らない）**。新しい起動コードを受け取れるのは、今と同じ「サーバが `open` で開くタブ」だけ。そのタブが交換して `localStorage` に入れたトークンを、401 になった古いタブが `storage` イベントで拾って復帰する。`localStorage` はオリジン（＝ポート）単位なので、他サイト・Play の dev サーバからは読めも書けもしない。
- 「古いタブが自分で新しい起動コードを取りに行く」方式は、安全に作れない（後述）。採用しない。

## 脅威の前提
| 相手 | できること | この設計での扱い |
|---|---|---|
| 悪いサイト（ブラウザ内） | `127.0.0.1:4317` へリクエスト。DNS rebinding | 既存の Host/Origin 検証で止まる。`localStorage` は別オリジンなので触れない |
| Play の dev サーバ（別ポートの別オリジン） | 自分のオリジンでの JS 実行、iframe 内からの `postMessage` | `localStorage`・`storage` イベント・BroadcastChannel は同一オリジン限定。**`postMessage` や `window.name` は受け口にしない** |
| 同じユーザーのローカルプロセス（AI エージェント等） | ヘッダを自由に付けて API を叩く、ホーム配下のファイルを読む、`ps` を見る | 認証なしで資格情報を返す API を **作らない**。ディスクにはダイジェストしか置かない。ブラウザのプロファイル（Chrome の `localStorage` の leveldb）は今もこの相手から読めるが、これは今回の変更で増えるリスクではない |

同じユーザーが **書き込み** までできる場合（`state.json` に自分のダイジェストを足す等）は防げないが、その相手は soma-kanban のソースや DB を直接書き換えられるので、ここで守る対象にしない。

## A: 2 回目以降の起動の判別
`tsx watch` は再起動のたびに子プロセスを作り直し、環境変数は親のものがそのまま渡る（再起動回数などは渡さない。tsx 4.23 で確認）。子から親の環境変数は書き換えられないので、「前に開いた」記録はファイルに残すしかない。

- **dev の目印**: ルート `package.json` の `dev` スクリプトで、実行ごとに 128bit の乱数を作る
  ```sh
  export SOMA_KANBAN_DEV_RUN_ID=$(node -e "process.stdout.write(require('node:crypto').randomBytes(16).toString('hex'))")
  ```
  run ID は資格情報ではない（知られても困らない）。乱数にするのは、前回の `npm run dev` と取り違えないため（PID は再利用される）。
- **dev の判定** `resolveDevRun(env)`: `NODE_ENV !== 'production'` かつ `SOMA_KANBAN_DEV_RUN_ID` が `/^[0-9a-f]{32}$/` に一致するときだけ `{ runId }`、それ以外は `null`。本番で値があったら `DEV_ORIGINS` と同じく警告して無視する。`SOMA_KANBAN_DEV_ORIGINS` は判定に使わない（「どのオリジンを許すか」と「dev か」は別の関心）。
  - `apps/server` 単体の `npm run dev`（run ID なし）は今と同じ動き（毎回開く）になる。
- **開くかどうか** `shouldOpenBrowser({ platform, noOpen, devRun, isFirstLaunchOfRun })`:
  `platform === 'darwin' && noOpen !== '1' && (devRun === null || isFirstLaunchOfRun)`
- `isFirstLaunchOfRun` は、`state.json` の `runId` が今の run ID と違う（またはファイルが無い・読めない）こと。判定したらすぐ今の run ID で書き込み、それから `open` する。
- 書き込みに失敗したら警告して続ける。次の再起動でまた開く（今の動きに戻るだけで、危なくはならない）。
- 起動 URL の `console.log` は今どおり起動ごとに 1 行。再起動ではタブを開かないので、手で開くための唯一の手段として残す（ログを増やさない）。

## B: セッションの引き継ぎ（dev のみ）
### 保存するもの
`<home>/dev-auth/state.json`（`home` は `openStore` と同じ解決: `SOMA_KANBAN_HOME` か `~/.soma-kanban`。worktree の外）
```json
{ "version": 1, "runId": "<32hex>", "sessions": [{ "digest": "<sha256 hex>", "expiresAt": 1765000000000 }] }
```
- **トークン本体は保存しない**。サーバは照合できればよいので、`HookTokenRegistry` と同じくダイジェストだけで足りる。トークンは 256bit の乱数なので、塩なし SHA-256 でも元に戻せない。ファイルを読まれても、使える資格情報は出ない。
- 有効期限: 発行から **12 時間**（絶対期限、延長しない）。件数は最大 32（古い順に捨てる）。読み込み時と書き込み時に期限切れを落とす。
- run ID が今と違ったら、中身を全部捨てる。`npm run dev` をやり直せば、それまでのトークンはすべて失効する。
- メモリ上のセッショントークンもダイジェストで持つように揃える（照合は全件比較を維持）。復元したものには `expiresAt` を照合時に効かせる。本番のメモリだけのトークンは今どおり期限なし。

### ファイルの扱い（symlink・権限）
- ディレクトリ: 無ければ `mkdirSync(dir, { mode: 0o700 })`。その後 `lstatSync` で「symlink でない・ディレクトリ・`uid === process.getuid()`・`(mode & 0o077) === 0`」を確かめる。合わなければ **chmod で直さず**、警告して永続化を無効にする（誰かが先に作った可能性があるため）。
- 読み込み: `openSync(path, O_RDONLY | O_NOFOLLOW)`（symlink なら ELOOP で失敗）→ `fstatSync` で「通常ファイル・所有者が自分・`mode & 0o077 === 0`・64KiB 以下」→ JSON を形まで検証（version・runId の形式・digest の形式・expiresAt が数値）。どこかで失敗したら、中身を出さずに理由（`ELOOP`・`bad-mode` 等）だけ警告し、空の状態から始める。
- 書き込み: 同じディレクトリに `state.json.<乱数>.tmp` を `openSync(tmp, 'wx', 0o600)`（O_EXCL なので既存ファイル・symlink には書かない）で作って書き、`renameSync` で置き換える。rename は置き換え先が symlink でもリンク先を辿らない。
- 終了時の削除はしない。`tsx watch` は再起動でも子に SIGTERM を送るので、「dev の終了」と「再起動」を子からは区別できない。残っても中身はダイジェストと run ID だけで、次の `npm run dev` で捨てられる。

### 本番で絶対に有効にならない条件
1. `resolveDevRun` が `NODE_ENV === 'production'` なら必ず `null`（他の環境変数に関わらず）。`npm start` と e2e は `NODE_ENV=production` を付けている。
2. `devRun === null` のときは `dev-auth` モジュールの関数を一切呼ばない（`main.ts` で分岐）。`createAuthContext` は既定で「復元なし・保存なし」。
3. テストで「production + 正しい run ID → `null`」「`devRun === null` のとき `state.json` が作られない」を固定する。

### ディスクに残るリスクの評価
- 残るのはダイジェスト・期限・run ID だけ。読まれても使えない。Time Machine 等のバックアップに入っても同じ。
- 書き換えられた場合（自分のダイジェストを足す）はセッションを作れてしまうが、それができる相手はソースも書き換えられるので、増えるリスクは実質ない。所有者・権限の確認は、別ユーザーや設定ミスへの保険。
- **トークン本体を保存する案（Issue の例）より明確に安全**なので、こちらを推す。

## C: 開いている画面の自動復帰
### 採用: 同じオリジンのタブ間で受け渡す（`storage` イベント）
新しい起動コードを受け取る経路は、今と同じ「サーバが `open` で開く URL のフラグメント」だけ。新しい経路は足さない。
1. 古いタブが 401 を受ける → トークンを捨て、「待機中」の案内を画面の上に出す（App はマウントしたまま）。`window` の `storage` イベントの購読を始める。
2. 新しいタブ（本番の再起動、または dev の最初の起動で開いたもの）が起動コードを交換し、`localStorage` にトークンを入れる。
3. 古いタブが `storage` イベント（`key === SESSION_TOKEN_STORAGE_KEY`、値が `/^[0-9a-f]{64}$/`）を受けたら `location.reload()` する。`init()` が保存済みトークンを読んで `ready` になる。
- 401 を受けた時点で、すでに `localStorage` の値が「401 になったトークン」と違うなら、イベントを待たずにすぐ reload する（新しいタブの方が先に交換した場合）。
- **競合の注意（必須）**: 今の `clear()` は `localStorage` を無条件で消す。新しいタブが入れた直後に古いタブの 401 が届くと、新しいトークンを消してしまう。**「保存値が 401 になったトークンと同じときだけ消す」** に変える。そのため `onUnauthorized` に「どのトークンで送ったか」を渡す。
- 復帰を in-place（ストアの再取得と WS 再接続）でなく reload にするのは、ストアに一括の再読み込みが無く、各ストアに足すより確実なため。書きかけの入力は失われる。dev では B で 401 自体が起きなくなるので、これが起きるのは `npm run dev` のやり直しと本番の再起動だけ。

### 攻撃ごとの評価
| 相手 | 評価 |
|---|---|
| 悪いサイト | 別オリジンなので `localStorage` を書けず、`storage` イベントも届かない。安全 |
| Play の dev サーバ（iframe 内も含む） | 同上。`postMessage` を受け口にしないことが条件 |
| 同じユーザーのプロセス | 新しく取得できる経路が無い（起動コードを返す API を作らない）。ブラウザの外からタブの `localStorage` へは書けない（プロファイルのファイルを直接いじれる相手は前提外） |

### 見送った案
| 案 | 見送る理由 |
|---|---|
| 認証なしで新しい起動コードを返す API | どのローカルプロセスでも取れる。認証が無いのと同じ |
| 古いトークンを新しいサーバで交換する | 新しいサーバが古いトークンを知っている必要がある＝本番でも永続化（B の本番版）になる。決定に反する |
| WS で新しいコードを押し込む | 再起動後の WS に繋げる時点で認証済みである必要があり、鶏と卵。認証なしで繋げるなら上と同じ問題 |
| `postMessage`・`window.opener` | タブ同士に参照が無い。`message` を受ける口を作ると、iframe の Play ページなど他オリジンからも送れてしまう |

根本の理由: 本番で再起動した後の古いタブは、新しいサーバに対して自分を証明する材料を何も持っていない。証明できない相手に資格情報を渡せば、同じことを誰でもできる。ユーザーが信頼できる経路は「サーバが `open` で開いた URL」だけ。

### 案内文（`import.meta.env.DEV` で切り替え。本番ビルドは false）
- 401（dev）: 「開発サーバが新しく起動しました。新しく開いたタブで認証されると、この画面も自動で戻ります。タブが開かなかったら、`npm run dev` のターミナルに出ている URL を開いてください」
- 401（本番）: 「サーバが再起動しました。新しく開いたタブで認証されると、この画面も自動で戻ります。開かなかったら、`npm start` を実行し直して表示された URL を開いてください」
- 起動コード無し・期限切れ（dev）: 「起動コードが無い、または期限切れです。`npm run dev` のターミナルに出ている最新の URL を開いてください（120 秒で期限切れ。切れていたら `npm run dev` をやり直してください）」
- 本番の起動コード無しは今の文言のまま。

## 実装タスク（2 つ。互いに独立で並行できる）
### S: サーバ（A + B）
触るファイル
- 新規 `apps/server/src/dev-auth.ts`: `resolveDevRun(env)`、`openDevAuthState({ home, runId, now })` → `{ isFirstLaunchOfRun, restoredSessions, recordSession(digest, expiresAt) }`。ファイルの検証と書き込みは上の「ファイルの扱い」どおり。失敗は警告して memory-only に落ちる（例外を外へ出さない）
- 新規 `apps/server/src/launch-browser.ts`: `shouldOpenBrowser(...)` と、`execFile('open', [url])` を呼ぶ関数（`execFile` は引数で差し替え可能にしてテストする）
- `apps/server/src/http/security/auth.ts`: セッショントークンをダイジェストで保持。`AuthContextOptions` に `restoredSessions?: { digest; expiresAt }[]` と `onSessionIssued?(digest, expiresAt)` を足す。期限は `now()` で判定（既存どおり setTimeout は使わない）
- `apps/server/src/main.ts`: 上の関数をつなぐだけ（判定ロジックを main に置かない。main はテストできないため）
- ルート `package.json` の `dev`: `SOMA_KANBAN_DEV_RUN_ID` を生成して export
- `docs/architecture.md`「セキュリティ」の「セッショントークン」の行に、dev だけダイジェストを `<home>/dev-auth/state.json` に保存すること・本番は保存しないことを 1〜2 行で追記

テストで確かめること（新規 `apps/server/src/dev-auth.test.ts` ほか。一時ディレクトリを使う）
- `resolveDevRun`: production + 正しい run ID → null／run ID 無し → null／形式違い（31 桁・大文字・空）→ null／dev + 正しい → `{ runId }`
- `shouldOpenBrowser`: **dev で 2 回目以降（`isFirstLaunchOfRun=false`）は false**（Issue の完成条件）／dev の 1 回目は true／devRun null は今どおり true／`NO_OPEN=1`・非 darwin は false
- `openDevAuthState`: ファイル無し → 1 回目／同じ run ID で開き直し → 2 回目で、前回 `recordSession` したダイジェストが返る／別 run ID → 1 回目で、セッションは空／期限切れは返らない／33 件目で最古が落ちる
- 安全性: `state.json` が symlink → 中身を使わない・リンク先を書き換えない／mode 0644 のファイル → 使わない／ディレクトリが 0755 → 永続化しない（作り直さない）／壊れた JSON・64KiB 超 → 空から／作られたファイルが 0600、ディレクトリが 0700
- `auth.ts`: 復元したダイジェストに対応するトークンが通る／期限を過ぎた復元トークンは通らない／交換時に `onSessionIssued` が呼ばれ、渡されるのがトークン本体でない（ダイジェスト）こと／オプション無しなら今の挙動のまま（既存テストが全部通る）
- 警告の文言に、トークン・ダイジェスト・起動コードが入らないこと

### W: Web（C + 案内文）
触るファイル
- `apps/web/src/lib/api/client.ts`: `onUnauthorized` に送ったトークンを渡す（`onUnauthorized?(rejectedToken: string | undefined)`）
- `apps/web/src/lib/api/auth.svelte.ts`:
  - `clear()` を「保存値が `rejectedToken` と同じときだけ消す」に変える（引数で受ける）
  - `handleUnauthorized(rejectedToken)`: 今のトークンと違う（＝もう新しいのを持っている）なら何もしない。保存値が別の有効な形式なら `onRecovered` を即呼ぶ。そうでなければ unauthenticated にして `storage` イベントを購読
  - `storage` イベントは `key` と値の形式（`/^[0-9a-f]{64}$/`）を確かめてから `onRecovered`。購読は 1 回だけ（多重登録しない）
  - 案内文を dev／本番で切り替える。`isDev` を `AuthSessionOptions` で差し替え可能にし、既定は `import.meta.env.DEV`
  - テストのため `addEventListener` を持つ対象（既定 `globalThis`）と `onRecovered`（既定 `location.reload()`）も差し替え可能にする
- `apps/web/src/lib/api/ws.ts`: チケット取得の 401 では WS を止めるだけにして、認証の処理は api 側の `onUnauthorized` に一本化する（二重に `clear` しない）
- `apps/web/src/lib/stores/index.ts`: 上のつなぎ替え
- `apps/web/src/main.ts`（と必要なら `AuthNotice.svelte`）: App のマウント後に unauthenticated になったら、App の上に案内を重ねて出す（今は App マウント後の 401 で案内が出ない）。色・余白は `tokens.css` の変数で

テストで確かめること（`auth.test.ts` ほか）
- 401 → 保存値が同じトークン → 保存値が消え、案内文が出る
- 401 → 保存値がすでに新しいトークン → 保存値を消さず、`onRecovered` が呼ばれる（競合の回帰テスト）
- 401 の後、`storage` イベント（正しい key・正しい形式）→ `onRecovered`／別の key・形式違い・`newValue === null` → 呼ばれない
- 古いトークンで送ったリクエストの 401 が、新しいトークンを持った後に届いても何もしない
- `isDev` true／false で 401 と起動コード無しの文言が変わる（本番の起動コード無しは今の文言のまま）
- WS チケットの 401 で `clear` が 2 回呼ばれない

### UI の確認（人間）
dev: `npm run dev` → タブが 1 つ開く → server のファイルを保存 → タブが増えず、開いていた画面がそのまま使える。`npm run dev` をやり直す → 新しいタブが開き、古いタブも自動で戻る。本番: `npm start` を 2 回目に起動 → 古いタブが自動で戻る。

## 範囲外で気づいたこと（今回は触らない）
- 別プロセス（例: Play の dev サーバ）が先に `5173` を取っていると、Vite は `strictPort` で起動に失敗するが、サーバは起動して `http://localhost:5173/#code=...` を開く。起動コードがそのプロセスのページに渡る。サーバ側で「dev のときは Vite が起きてから開く」か「開く前に `5173` が Vite か確かめる」対策が別 Issue で要る
- `open` の引数（起動コード付き URL）は、一瞬だけ `ps` で同じユーザーから見える。A で開く回数が減るので、露出は今より減る

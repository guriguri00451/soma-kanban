# soma-kanban

## セットアップ・確認
- セットアップ: `npm install`
- 確認: `npm run typecheck && npm test && npm run build`
- shared は server の `pretest` / `pretypecheck` で自動ビルドされる
- 開発: `npm run dev`（server :4317 + Vite。Vite は `/api` を server へ proxy）

## 構成
- `apps/server`: Hono のローカルサーバ（127.0.0.1 のみ）。API/WS/PTY/Store
- `apps/web`: Svelte 5 + Vite の UI
- `packages/shared`: server と web で共有する型（API 契約・データモデル）

## ルール
- 色・フォント・余白などは `apps/web/src/styles/tokens.css` の CSS 変数から使う（直書き禁止。スキン差し替えのため）
- 外部の CDN・Web フォントを読まない（完全オフラインで動かす）
- コードのコメントは WHY だけ書く

import { defineConfig } from 'vitest/config'

// 通常の `npm test`（各ワークスペースの vitest）には含めない。`npm run e2e` からだけ使う
export default defineConfig({
  test: {
    include: ['e2e/**/*.e2e.ts'],
    root: new URL('..', import.meta.url).pathname,
    // 1 本のシナリオが子プロセス・git・ブラウザを順に使うので、既定の 5 秒では足りない
    testTimeout: 120_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
})

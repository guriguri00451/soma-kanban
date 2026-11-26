import { defineConfig } from 'vitest/config'
import { svelte } from '@sveltejs/vite-plugin-svelte'

export default defineConfig({
  plugins: [svelte()],
  // vitest では Svelte をブラウザ向けビルドで解決しないと mount() が使えない
  resolve: process.env.VITEST ? { conditions: ['browser'] } : undefined,
  server: {
    // 5173 固定（server の SOMA_KANBAN_DEV_ORIGINS と揃える）。ズレると 403 になるので別ポートに逃げさせない
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:4317',
      '/ws': { target: 'http://127.0.0.1:4317', ws: true },
    },
  },
  test: {
    environment: 'jsdom',
  },
})

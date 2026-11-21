import { defineConfig } from 'vitest/config'
import { svelte } from '@sveltejs/vite-plugin-svelte'

export default defineConfig({
  plugins: [svelte()],
  // vitest では Svelte をブラウザ向けビルドで解決しないと mount() が使えない
  resolve: process.env.VITEST ? { conditions: ['browser'] } : undefined,
  server: {
    proxy: { '/api': 'http://127.0.0.1:4317' },
  },
  test: {
    environment: 'jsdom',
  },
})

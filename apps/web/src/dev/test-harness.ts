import { createApiClient } from '../lib/api/client'
import { createWsClient } from '../lib/api/ws'
import { createStores } from '../lib/stores'
import { createMockServer } from './mock-api'
import type { MockFixtures } from './fixtures'

// jsdom には Web Animations API が無く、svelte の animate:flip が getAnimations() で落ちる
if (typeof Element.prototype.getAnimations !== 'function') {
  Element.prototype.getAnimations = () => []
}

/** コンポーネントのテスト用。本物の api/ws クライアントをモックサーバにつないでストアを作る */
export function createTestStores(fixtures?: MockFixtures) {
  const server = createMockServer(fixtures)
  const api = createApiClient({ fetch: server.fetch })
  const ws = createWsClient({ WebSocketImpl: server.WebSocketImpl })
  const stores = createStores({ api, ws })
  return { server, api, ws, stores }
}

export async function loadAll(stores: ReturnType<typeof createStores>): Promise<void> {
  await Promise.all([stores.projects.load(), stores.tasks.load(), stores.sessions.load()])
}

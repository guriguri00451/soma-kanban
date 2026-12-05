import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { API_PATHS, isGetProjectChatResponse, isPostProjectChatResponse, type TokenUsage } from '@soma-kanban/shared'
import { AgentRunError, UnsupportedAgentError, type RunAgent, type RunAgentInput } from '../../ai/runner.js'
import { createHarness, initRepo, useIsolatedGit, type Harness } from './test-harness.js'

beforeAll(useIsolatedGit)

const DRAFTS_REPLY = '分けて作るね\n```json\n{"drafts":[{"title":"A","description":"a"},{"title":"B","description":"b"}]}\n```'
const OVERVIEW_TEXT = '# 概要\nテスト用'

let h: Harness
let projectId: string
let presetId: string
let repo: string
let calls: RunAgentInput[]
let chatRunner: (input: RunAgentInput) => Promise<string>
let chatUsage: TokenUsage | undefined

// 概要生成のプロンプトとチャットのプロンプトを区別する。生成は常に成功させる
const runAgent: RunAgent = async (input) => {
  calls.push(input)
  if (input.prompt.includes(OVERVIEW_PROMPT_MARKER)) return { text: OVERVIEW_TEXT }
  return { text: await chatRunner(input), ...(chatUsage && { usage: chatUsage }) }
}

// 概要生成は追加後に非同期で走り calls に後から混ざるため、「チャットが走っていないこと」の検証では除外する
const OVERVIEW_PROMPT_MARKER = 'プロジェクト概要を日本語'
const chatCalls = () => calls.filter((call) => !call.prompt.includes(OVERVIEW_PROMPT_MARKER))

beforeEach(async () => {
  calls = []
  chatRunner = async () => DRAFTS_REPLY
  chatUsage = undefined
  h = createHarness({ runAgent })
  repo = initRepo(path.join(h.root, 'proj'))
  projectId = (await h.call('POST', API_PATHS.projects, { body: { path: repo } })).body.project.id
  presetId = h.services.store.presets.list()[0]!.id
})
afterEach(async () => { await h.close() })

const chat = (body: unknown, options: { token?: string | null } = {}) =>
  h.call('POST', API_PATHS.projectTaskChat(projectId), { body, ...options })
const validBody = () => ({ presetId, messages: [{ role: 'user', content: 'ログイン画面を作りたい' }] })

describe('POST task-chat', () => {
  it('returns the reply and drafts, running the agent in the project directory', async () => {
    const res = await chat(validBody())
    expect(res.status).toBe(200)
    expect(res.body.drafts).toEqual([{ title: 'A', description: 'a' }, { title: 'B', description: 'b' }])
    const chatCall = calls.find((call) => call.prompt.includes('ログイン画面を作りたい'))
    expect(chatCall?.cwd).toBe(repo)
  })

  it('returns only the reply when the output has no drafts', async () => {
    chatRunner = async () => 'もう少し詳しく教えてね'
    const res = await chat(validBody())
    expect(res.body).toEqual({ reply: 'もう少し詳しく教えてね', drafts: [] })
  })

  it('answers without waiting for a missing overview and starts generating it in the background', async () => {
    const res = await chat(validBody())
    expect(res.status).toBe(200)
    await expect.poll(async () => (await h.call('GET', API_PATHS.projectAiContext(projectId))).body.overview).toBe(OVERVIEW_TEXT)
  })

  it('rejects a second chat for the same project with 409 while one is running', async () => {
    let release: () => void = () => {}
    chatRunner = () => new Promise((resolve) => { release = () => resolve('done') })
    const first = chat(validBody())
    await expect.poll(() => calls.some((call) => call.prompt.includes('ログイン画面'))).toBe(true)
    const second = await chat(validBody())
    expect(second.status).toBe(409)
    expect(second.body.error.code).toBe('conflict')
    release()
    expect((await first).status).toBe(200)
    chatRunner = async () => 'ok'
    expect((await chat(validBody())).status).toBe(200)
  })

  it('returns 400 with a fixed message for an unsupported command', async () => {
    chatRunner = async () => { throw new UnsupportedAgentError() }
    const res = await chat(validBody())
    expect(res.status).toBe(400)
    expect(res.body.error.message).toBe('このプリセットはチャットに対応していません')
  })

  it('returns 502 without leaking the CLI output or paths when the run fails', async () => {
    chatRunner = async () => { throw new AgentRunError(`secret stderr at ${repo}/x`) }
    const res = await chat(validBody())
    expect(res.status).toBe(502)
    expect(JSON.stringify(res.body)).not.toContain('secret')
    expect(JSON.stringify(res.body)).not.toContain(repo)
  })

  it.each([
    ['empty messages', { messages: [] }],
    ['messages is not an array', { messages: 'hi' }],
    ['last message is from the assistant', { messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }] }],
    ['unknown role', { messages: [{ role: 'system', content: 'a' }] }],
    ['empty content', { messages: [{ role: 'user', content: '' }] }],
    ['too long content', { messages: [{ role: 'user', content: 'x'.repeat(20_001) }] }],
    ['too many messages', { messages: Array.from({ length: 51 }, () => ({ role: 'user', content: 'a' })) }],
    ['unknown preset', { presetId: 'nope' }],
    ['missing preset', { presetId: undefined }],
  ])('returns 400 for %s', async (_name, override) => {
    const res = await chat({ ...validBody(), ...override })
    expect(res.status).toBe(400)
    expect(chatCalls()).toEqual([])
  })

  it('returns 404 for an unknown project', async () => {
    const res = await h.call('POST', API_PATHS.projectTaskChat('missing'), { body: validBody() })
    expect(res.status).toBe(404)
  })
})

describe('project chat', () => {
  const USAGE: TokenUsage = { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheCreationTokens: 4 }
  const url = () => API_PATHS.projectChat(projectId)
  const send = (content = 'ログイン画面を作りたい') => h.call('POST', url(), { body: { presetId, content } })
  const history = async () => (await h.call('GET', url())).body
  const seed = (exchanges: number) => {
    for (let i = 0; i < exchanges; i++) {
      h.services.store.projectChat.addExchange(projectId, { role: 'user', content: 'q' }, { role: 'assistant', content: 'a' })
    }
  }

  it('starts empty', async () => {
    expect(await history()).toEqual({ entries: [], totalTokens: 0 })
  })

  it('saves and returns the user and assistant entries with drafts and usage', async () => {
    chatUsage = USAGE
    const res = await send()
    expect(res.status).toBe(200)
    expect(isPostProjectChatResponse(res.body)).toBe(true)
    expect(res.body.entries[0]).toMatchObject({ role: 'user', content: 'ログイン画面を作りたい' })
    expect(res.body.entries[1]).toMatchObject({ role: 'assistant', content: '分けて作るね', usage: USAGE })
    expect(res.body.entries[1].drafts).toHaveLength(2)
    const saved = await history()
    expect(isGetProjectChatResponse(saved)).toBe(true)
    expect(saved).toEqual({ entries: res.body.entries, totalTokens: 10 })
  })

  it('adds up usage across exchanges, skipping entries without usage', async () => {
    chatUsage = USAGE
    await send()
    chatUsage = undefined
    const unknown = await send()
    expect(unknown.body.entries[1]).not.toHaveProperty('usage')
    chatUsage = USAGE
    expect((await send()).body.totalTokens).toBe(20)
  })

  it('builds the prompt from the saved history, including earlier drafts, plus the new message', async () => {
    await send('最初の相談')
    await send('次の相談')
    const prompt = chatCalls()[1]!.prompt
    expect(prompt.indexOf('最初の相談')).toBeLessThan(prompt.indexOf('分けて作るね'))
    expect(prompt).toContain('{"drafts":[{"title":"A","description":"a"}')
    expect(prompt.indexOf('分けて作るね')).toBeLessThan(prompt.indexOf('次の相談'))
  })

  it.each([
    ['a failed run', async (): Promise<string> => { throw new AgentRunError(`secret at ${repo}`) }, 502],
    ['an unsupported command', async (): Promise<string> => { throw new UnsupportedAgentError() }, 400],
    ['a blank reply', async () => '  ', 502],
  ])('saves nothing after %s', async (_name, runner, status) => {
    chatRunner = runner
    const res = await send()
    expect(res.status).toBe(status)
    expect(JSON.stringify(res.body)).not.toContain(repo)
    expect((await history()).entries).toEqual([])
  })

  it('rejects another send, the old chat route and a reset with 409 while one is running', async () => {
    let release: () => void = () => {}
    chatRunner = () => new Promise((resolve) => { release = () => resolve('done') })
    const first = send()
    await expect.poll(() => chatCalls().length).toBe(1)
    expect((await send()).status).toBe(409)
    expect((await chat(validBody())).status).toBe(409)
    expect((await h.call('DELETE', url())).status).toBe(409)
    release()
    expect((await first).status).toBe(200)
  })

  it('accepts the 25th exchange and rejects the next one with 400', async () => {
    seed(24)
    expect((await send()).status).toBe(200)
    const res = await send()
    expect(res.status).toBe(400)
    expect(res.body.error.message).toBe('会話が長くなりました。リセットしてください')
    expect(chatCalls()).toHaveLength(1)
    expect((await history()).entries).toHaveLength(50)
  })

  it('reset clears the history but keeps the tasks', async () => {
    seed(1)
    h.services.store.tasks.create({ projectId, title: '残る' })
    expect((await h.call('DELETE', url())).status).toBe(204)
    expect(await history()).toEqual({ entries: [], totalTokens: 0 })
    expect(h.services.store.tasks.list({ projectId })).toHaveLength(1)
  })

  it('removes the history when the project is deleted', async () => {
    seed(1)
    h.services.store.projects.delete(projectId)
    expect(h.services.store.projectChat.list(projectId)).toEqual([])
  })

  it('returns 404 without saving when the project is deleted while the AI is running', async () => {
    chatRunner = async () => { h.services.store.projects.delete(projectId); return 'done' }
    expect((await send()).status).toBe(404)
  })

  it.each([
    ['empty content', { content: '' }],
    ['blank content', { content: '  \n' }],
    ['too long content', { content: 'x'.repeat(20_001) }],
    ['missing content', { content: undefined }],
    ['unknown preset', { presetId: 'nope' }],
  ])('returns 400 for %s', async (_name, override) => {
    const res = await h.call('POST', url(), { body: { presetId, content: 'hi', ...override } })
    expect(res.status).toBe(400)
    expect(chatCalls()).toEqual([])
  })

  it.each(['GET', 'POST', 'DELETE'])('%s returns 404 for an unknown project', async (method) => {
    const body = method === 'POST' ? { presetId, content: 'hi' } : undefined
    expect((await h.call(method, API_PATHS.projectChat('missing'), { body })).status).toBe(404)
  })
})

describe('ai-context routes', () => {
  it('reports missing, then stores a manual edit with edited: true', async () => {
    expect((await h.call('GET', API_PATHS.projectAiContext(projectId))).body.status).toBe('missing')
    const put = await h.call('PUT', API_PATHS.projectAiContext(projectId), { body: { overview: '手書き' } })
    expect(put.body).toMatchObject({ overview: '手書き', edited: true })
  })

  it('rejects a non-string overview with 400', async () => {
    expect((await h.call('PUT', API_PATHS.projectAiContext(projectId), { body: { overview: 1 } })).status).toBe(400)
  })

  it('refresh returns generating at once and overwrites a hand-edited overview (force)', async () => {
    await h.call('PUT', API_PATHS.projectAiContext(projectId), { body: { overview: '手書き' } })
    const res = await h.call('POST', API_PATHS.projectAiContextRefresh(projectId), { body: {} })
    expect(res.status).toBe(200)
    expect(res.body.status).toBe('generating')
    await expect.poll(async () => (await h.call('GET', API_PATHS.projectAiContext(projectId))).body).toMatchObject({
      overview: OVERVIEW_TEXT, status: 'ready', edited: false,
    })
  })
})

describe('ai roles routes', () => {
  it('lists the seeded roles and replaces them all', async () => {
    const list = await h.call('GET', API_PATHS.aiRoles)
    expect(list.body.roles.length).toBeGreaterThan(0)
    const put = await h.call('PUT', API_PATHS.aiRoles, { body: { roles: [{ id: 'qa', name: 'QA', content: 'テストする' }] } })
    expect(put.body.roles).toEqual([{ id: 'qa', name: 'QA', content: 'テストする' }])
    expect((await h.call('GET', API_PATHS.aiRoles)).body.roles).toHaveLength(1)
  })

  it.each([
    ['path traversal id', [{ id: '../evil', name: 'x', content: 'y' }]],
    ['empty name', [{ id: 'a', name: '', content: 'y' }]],
    ['not an array', 'nope'],
  ])('returns 400 for %s', async (_name, roles) => {
    expect((await h.call('PUT', API_PATHS.aiRoles, { body: { roles } })).status).toBe(400)
  })
})

describe('guards', () => {
  const endpoints: Array<[string, () => string, unknown?]> = [
    ['POST', () => API_PATHS.projectTaskChat(projectId), validBody()],
    ['GET', () => API_PATHS.projectChat(projectId)],
    ['POST', () => API_PATHS.projectChat(projectId), { presetId: 'p', content: 'x' }],
    ['DELETE', () => API_PATHS.projectChat(projectId)],
    ['GET', () => API_PATHS.projectAiContext(projectId)],
    ['PUT', () => API_PATHS.projectAiContext(projectId), { overview: 'x' }],
    ['POST', () => API_PATHS.projectAiContextRefresh(projectId), {}],
    ['GET', () => API_PATHS.aiRoles],
    ['PUT', () => API_PATHS.aiRoles, { roles: [] }],
  ]

  it.each(endpoints)('%s without a token returns 401', async (method, url, body) => {
    expect((await h.call(method, url(), { body, token: null })).status).toBe(401)
  })

  it.each(endpoints)('%s from a foreign Host returns 403', async (method, url, body) => {
    expect((await h.call(method, url(), { body, headers: { Host: 'evil.example' } })).status).toBe(403)
  })

  it('never ran the agent for rejected requests', async () => {
    await h.call('POST', API_PATHS.projectTaskChat(projectId), { body: validBody(), token: null })
    expect(chatCalls()).toEqual([])
  })
})

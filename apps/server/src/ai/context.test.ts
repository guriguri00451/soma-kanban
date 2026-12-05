import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentPreset } from '@soma-kanban/shared'
import { openStore, type Store } from '../store/index.js'
import { InvalidIdError, createContextStore, type ContextStore } from './context-store.js'
import { generateOverview, shouldRegenerate } from './overview.js'
import { InvalidRolesError, createRoleStore } from './roles.js'
import type { RunAgent } from './runner.js'
import { STARTUP_FAILURE_MESSAGE, refreshStaleOverviews, selectStaleProjects } from './startup.js'

let home: string
beforeEach(async () => { home = await fs.mkdtemp(path.join(os.tmpdir(), 'soma-ai-ctx-')) })
afterEach(async () => { await fs.rm(home, { recursive: true, force: true }) })

const preset: AgentPreset = { id: 'p1', name: 'Claude', command: 'claude', args: [], env: {} }
const PROJECT_ID = 'proj-1'
const project = { id: PROJECT_ID, path: '/repo' }
const headOf = (sha: string | undefined) => async () => sha

describe('context-store', () => {
  it.each(['../evil', 'a/b', '', '.', '..', 'a b', 'x'.repeat(65), 'a\0b'])('rejects invalid id %j', async (id) => {
    const store = createContextStore(home)
    await expect(store.get(id)).rejects.toBeInstanceOf(InvalidIdError)
    await expect(store.saveEdited(id, 'x')).rejects.toBeInstanceOf(InvalidIdError)
    expect(() => store.tryBeginGeneration(id)).toThrow(InvalidIdError)
  })

  it('returns missing when nothing is saved', async () => {
    expect(await createContextStore(home).get(PROJECT_ID)).toEqual({ overview: '', edited: false, status: 'missing' })
  })

  it('saves generated overview with meta and no leftover temp files', async () => {
    const store = createContextStore(home)
    const context = await store.saveGenerated(PROJECT_ID, '概要', 'abc')
    expect(context).toMatchObject({ overview: '概要', headSha: 'abc', edited: false, status: 'ready' })
    expect(context.generatedAt).toBeTruthy()
    const files = await fs.readdir(path.join(home, 'ai', 'projects', PROJECT_ID))
    expect(files.sort()).toEqual(['meta.json', 'overview.md'])
  })

  it('marks edited and keeps generation meta on manual save', async () => {
    const store = createContextStore(home)
    await store.saveGenerated(PROJECT_ID, '概要', 'abc')
    expect(await store.saveEdited(PROJECT_ID, '手書き')).toMatchObject({ overview: '手書き', headSha: 'abc', edited: true })
  })

  it('treats broken meta.json as no meta', async () => {
    const store = createContextStore(home)
    await store.saveGenerated(PROJECT_ID, '概要', 'abc')
    await fs.writeFile(path.join(home, 'ai', 'projects', PROJECT_ID, 'meta.json'), '{broken')
    expect(await store.get(PROJECT_ID)).toEqual({ overview: '概要', edited: false, status: 'ready' })
  })
})

describe('roles', () => {
  it('seeds engineer and designer on first list', async () => {
    const roles = await createRoleStore(home).list()
    expect(roles.map((role) => role.id)).toEqual(['designer', 'engineer'])
  })

  it('does not bring seeded roles back after the user deleted all', async () => {
    const roleStore = createRoleStore(home)
    await roleStore.list()
    await roleStore.replaceAll([])
    expect(await createRoleStore(home).list()).toEqual([])
  })

  it('does not re-add a deleted seed role', async () => {
    const roleStore = createRoleStore(home)
    const [designer] = (await roleStore.list()).filter((role) => role.id === 'designer')
    await roleStore.replaceAll([designer])
    expect((await roleStore.list()).map((role) => role.id)).toEqual(['designer'])
  })

  it('does not seed when the first call is a replace', async () => {
    const roleStore = createRoleStore(home)
    await roleStore.replaceAll([{ id: 'qa', name: 'QA', content: '本文\n2行目' }])
    expect(await roleStore.list()).toEqual([{ id: 'qa', name: 'QA', content: '本文\n2行目' }])
  })

  it('round-trips content starting with a blank line', async () => {
    const roleStore = createRoleStore(home)
    await roleStore.replaceAll([{ id: 'qa', name: 'QA', content: '\n先頭が空行' }])
    expect((await roleStore.list())[0]!.content).toBe('\n先頭が空行')
  })

  it.each([
    ['invalid id', [{ id: '../x', name: 'a', content: '' }]],
    ['duplicate id', [{ id: 'a', name: 'a', content: '' }, { id: 'a', name: 'b', content: '' }]],
    ['empty name', [{ id: 'a', name: ' ', content: '' }]],
    ['multi-line name', [{ id: 'a', name: 'a\nb', content: '' }]],
    ['long name', [{ id: 'a', name: 'x'.repeat(51), content: '' }]],
    ['long content', [{ id: 'a', name: 'a', content: 'x'.repeat(5001) }]],
    ['too many roles', Array.from({ length: 21 }, (_, i) => ({ id: `r${i}`, name: 'n', content: '' }))],
    ['not an array', 'x'],
  ])('rejects %s', async (_label, input) => {
    await expect(createRoleStore(home).replaceAll(input)).rejects.toBeInstanceOf(InvalidRolesError)
  })

  it('leaves stored roles untouched when validation fails', async () => {
    const roleStore = createRoleStore(home)
    await roleStore.list()
    await expect(roleStore.replaceAll([{ id: '../x', name: 'a', content: '' }])).rejects.toBeInstanceOf(InvalidRolesError)
    expect((await roleStore.list()).map((role) => role.id)).toEqual(['designer', 'engineer'])
  })
})

describe('shouldRegenerate', () => {
  const ready = { overview: 'x', edited: false, status: 'ready' as const, headSha: 'a' }
  it('regenerates when missing', () => expect(shouldRegenerate({ overview: '', edited: false, status: 'missing' }, 'a')).toBe(true))
  it('regenerates when HEAD changed', () => expect(shouldRegenerate(ready, 'b')).toBe(true))
  it('skips when HEAD is the same', () => expect(shouldRegenerate(ready, 'a')).toBe(false))
  it('skips when HEAD is unknown but cached', () => expect(shouldRegenerate(ready, undefined)).toBe(false))
  it('never regenerates edited overview', () => expect(shouldRegenerate({ ...ready, edited: true }, 'b')).toBe(false))
})

describe('generateOverview', () => {
  let contextStore: ContextStore
  beforeEach(() => { contextStore = createContextStore(home) })
  const run = (runAgent: RunAgent, extra: { force?: boolean; head?: string } = {}) =>
    generateOverview({ runAgent, preset, project, contextStore, force: extra.force, resolveHeadSha: headOf(extra.head ?? 'h1') })

  it('generates and saves when there is no cache', async () => {
    const runAgent = vi.fn<RunAgent>().mockResolvedValue({ text: '  # 概要\n' })
    const result = await run(runAgent)
    expect(result).toMatchObject({ kind: 'generated', context: { overview: '# 概要', headSha: 'h1', status: 'ready' } })
    expect(runAgent).toHaveBeenCalledWith(expect.objectContaining({ preset, cwd: '/repo' }))
  })

  it('skips when HEAD is unchanged and regenerates when it changed', async () => {
    const runAgent = vi.fn<RunAgent>().mockResolvedValue({ text: 'v1' })
    await run(runAgent)
    expect((await run(runAgent)).kind).toBe('skipped')
    runAgent.mockResolvedValue({ text: 'v2' })
    expect(await run(runAgent, { head: 'h2' })).toMatchObject({ kind: 'generated', context: { overview: 'v2', headSha: 'h2' } })
  })

  it('does not overwrite an edited overview automatically', async () => {
    await contextStore.saveGenerated(PROJECT_ID, 'v1', 'h1')
    await contextStore.saveEdited(PROJECT_ID, '手書き')
    const runAgent = vi.fn<RunAgent>().mockResolvedValue({ text: 'new' })
    expect((await run(runAgent, { head: 'h2' })).kind).toBe('skipped')
    expect(runAgent).not.toHaveBeenCalled()
    expect((await contextStore.get(PROJECT_ID)).overview).toBe('手書き')
  })

  it('overwrites an edited overview with force and clears edited', async () => {
    await contextStore.saveEdited(PROJECT_ID, '手書き')
    const result = await run(vi.fn<RunAgent>().mockResolvedValue({ text: 'new' }), { force: true })
    expect(result).toMatchObject({ kind: 'generated', context: { overview: 'new', edited: false } })
  })

  it('runs only once for concurrent calls on the same project and reports generating', async () => {
    let release!: (value: string) => void
    const runAgent = vi.fn<RunAgent>(() => new Promise((resolve) => { release = (text) => resolve({ text }) }))
    const first = run(runAgent)
    await vi.waitFor(() => expect(runAgent).toHaveBeenCalled())
    const second = await run(runAgent)
    expect(second).toMatchObject({ kind: 'busy', context: { status: 'generating' } })
    release('done')
    expect((await first).kind).toBe('generated')
    expect(runAgent).toHaveBeenCalledTimes(1)
  })

  it('releases the lock and keeps the old overview when the agent fails', async () => {
    await contextStore.saveGenerated(PROJECT_ID, 'old', 'h0')
    await expect(run(vi.fn<RunAgent>().mockRejectedValue(new Error('boom')), { head: 'h1' })).rejects.toThrow('boom')
    expect(await contextStore.get(PROJECT_ID)).toMatchObject({ overview: 'old', status: 'ready' })
  })

  it('rejects empty output without saving', async () => {
    await expect(run(vi.fn<RunAgent>().mockResolvedValue({ text: '  \n' }))).rejects.toThrow('概要を生成できませんでした')
    expect((await contextStore.get(PROJECT_ID)).status).toBe('missing')
  })

  it('rejects an invalid project id before running anything', async () => {
    const runAgent = vi.fn<RunAgent>()
    await expect(generateOverview({ runAgent, preset, project: { id: '../x', path: '/repo' }, contextStore })).rejects.toBeInstanceOf(InvalidIdError)
    expect(runAgent).not.toHaveBeenCalled()
  })
})

describe('startup refresh (A1)', () => {
  let store: Store
  let contextStore: ContextStore
  beforeEach(() => {
    store = openStore({ home })
    contextStore = createContextStore(home)
    store.presets.create({ name: 'Shell', command: 'bash', args: [], env: {} })
    store.presets.create({ name: 'Claude', command: '/usr/local/bin/claude', args: [], env: {} })
  })
  afterEach(() => store.close())

  const addProject = (name: string, columns: Array<'todo' | 'done'>) => {
    const created = store.projects.create({ name, path: `/repo/${name}`, source: 'manual' })
    for (const column of columns) {
      const task = store.tasks.create({ projectId: created.id, title: 't', description: '' })
      if (column === 'done') store.tasks.move(task.id, 'done', 0, { manual: true })
    }
    return created
  }

  it('selects only projects with unfinished tasks that lack cache or have a new HEAD', async () => {
    const missing = addProject('missing', ['todo'])
    const changed = addProject('changed', ['todo'])
    const fresh = addProject('fresh', ['todo'])
    const edited = addProject('edited', ['todo'])
    const allDone = addProject('all-done', ['done'])
    const noTasks = addProject('no-tasks', [])
    await contextStore.saveGenerated(changed.id, 'x', 'old')
    await contextStore.saveGenerated(fresh.id, 'x', 'h1')
    await contextStore.saveEdited(edited.id, 'x')
    const selected = await selectStaleProjects({ store, contextStore, resolveHeadSha: headOf('h1') })
    expect(selected.map((p) => p.id).sort()).toEqual([missing.id, changed.id].sort())
    expect(selected.map((p) => p.id)).not.toContain(allDone.id)
    expect(selected.map((p) => p.id)).not.toContain(noTasks.id)
  })

  it('generates serially with the first supported preset', async () => {
    addProject('a', ['todo'])
    addProject('b', ['todo'])
    let running = 0
    let maxRunning = 0
    const usedCommands: string[] = []
    const runAgent: RunAgent = async ({ preset: used }) => {
      usedCommands.push(used.command)
      maxRunning = Math.max(maxRunning, ++running)
      await new Promise((resolve) => setTimeout(resolve, 5))
      running--
      return { text: '概要' }
    }
    await refreshStaleOverviews({ store, contextStore, runAgent, resolveHeadSha: headOf('h1') })
    expect(maxRunning).toBe(1)
    expect(usedCommands).toEqual(['/usr/local/bin/claude', '/usr/local/bin/claude'])
  })

  it('continues after a failure and logs only a fixed message', async () => {
    const first = addProject('a', ['todo'])
    const second = addProject('b', ['todo'])
    const log = vi.fn()
    const runAgent = vi.fn<RunAgent>()
      .mockRejectedValueOnce(new Error('/secret/path leaked'))
      .mockResolvedValueOnce({ text: '概要' })
    await refreshStaleOverviews({ store, contextStore, runAgent, resolveHeadSha: headOf('h1'), log })
    expect(log).toHaveBeenCalledOnce()
    expect(log).toHaveBeenCalledWith(STARTUP_FAILURE_MESSAGE)
    const statuses = await Promise.all([first, second].map(async (p) => (await contextStore.get(p.id)).status))
    expect(statuses.sort()).toEqual(['missing', 'ready'])
  })

  it('does nothing when no preset is supported', async () => {
    for (const preset of store.presets.list()) if (preset.command !== 'bash') store.presets.delete(preset.id)
    addProject('a', ['todo'])
    const runAgent = vi.fn<RunAgent>()
    await refreshStaleOverviews({ store, contextStore, runAgent, resolveHeadSha: headOf('h1') })
    expect(runAgent).not.toHaveBeenCalled()
  })
})

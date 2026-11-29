import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { API_PATHS, type ProjectGithubSettings, type Task } from '@soma-kanban/shared'
import { GhError, type GhRunner } from '../../git/gh.js'
import type { GitRunner } from '../../git/exec.js'
import { createHarness, initRepo, useIsolatedGit, type Harness } from './test-harness.js'

beforeAll(useIsolatedGit)

const COMMIT_SHA = 'c'.repeat(40)
const ISSUE_URL = 'https://github.com/octo/repo/issues/7'
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

interface Call { tool: 'gh' | 'git'; args: string[]; input?: string | Buffer }

/** 実行コマンドの差し替え。呼ばれた引数を記録し、`fail` に積んだ失敗を次の 1 回だけ返す */
function createFakes() {
  const calls: Call[] = []
  const failures = new Map<string, Error>()
  const issue = { number: 7, title: 'Issue のタイトル', body: 'Issue の本文', url: ISSUE_URL }
  let repoName = 'octo/repo'
  let openPrUrl: string | undefined

  const record = (tool: Call['tool'], args: string[], input?: string | Buffer): string => {
    calls.push({ tool, args, input })
    // gh は `issue create` のように 2 語、git は `push` のように 1 語がコマンドの名前
    const key = tool === 'gh' ? `gh ${args[0]} ${args[1] ?? ''}`.trim() : `git ${args[0]}`
    const failure = failures.get(key)
    if (failure) {
      failures.delete(key)
      throw failure
    }
    return key
  }

  const gh: GhRunner = async (args) => {
    const key = record('gh', args)
    if (key === 'gh repo view') return args.some((arg) => arg.includes('defaultBranchRef')) ? 'main\n' : `${repoName}\n`
    if (key === 'gh label list') return '[{"name":"Existing"}]'
    if (key === 'gh issue create') return `${ISSUE_URL}\n`
    if (key === 'gh issue view') return JSON.stringify(issue)
    if (key === 'gh pr list') return JSON.stringify(openPrUrl ? [{ url: openPrUrl }] : [])
    if (key === 'gh pr create') return 'https://github.com/octo/repo/pull/9\n'
    return ''
  }
  const git: GitRunner = async (args, _cwd, options) => {
    const key = record('git', args, options?.input)
    if (key === 'git hash-object') return `${'b'.repeat(40)}\n`
    if (key === 'git write-tree') return `${'a'.repeat(40)}\n`
    if (key === 'git commit-tree') return `${COMMIT_SHA}\n`
    return ''
  }
  return {
    calls, issue, gh, git,
    setRepo: (name: string) => { repoName = name },
    setOpenPr: (url: string) => { openPrUrl = url },
    fail: (key: string, error: Error) => { failures.set(key, error) },
    ghCalls: (prefix: string) => calls.filter((call) => call.tool === 'gh' && `${call.args[0]} ${call.args[1] ?? ''}`.trim() === prefix),
    gitCalls: (subcommand: string) => calls.filter((call) => call.tool === 'git' && call.args[0] === subcommand),
  }
}

let h: Harness
let fakes: ReturnType<typeof createFakes>
let projectId: string

beforeEach(async () => {
  fakes = createFakes()
  h = createHarness({ githubRunners: { gh: fakes.gh, git: fakes.git } })
  const repo = initRepo(path.join(h.root, 'proj'))
  projectId = (await h.call('POST', API_PATHS.projects, { body: { path: repo } })).body.project.id
})
afterEach(async () => { await h.close() })

const settings = (patch: Partial<ProjectGithubSettings>): ProjectGithubSettings =>
  ({ isIssueEnabled: false, isPrEnabled: false, labels: [], ...patch })
const putSettings = (patch: Partial<ProjectGithubSettings>) =>
  h.call('PUT', API_PATHS.projectGithubSettings(projectId), { body: settings(patch) })
const createTask = (body: Record<string, unknown> = {}) =>
  h.call('POST', API_PATHS.tasks, { body: { projectId, title: '画面を直す', description: '色を青にする', createWorktree: false, ...body } })
const moveToDone = async (taskId: string) => {
  const res = await h.call('POST', API_PATHS.taskMove(taskId), { body: { column: 'done', order: 0 } })
  await h.services.github.whenIdle()
  return res
}
const taskOf = (id: string): Task => h.services.store.tasks.get(id)!

describe('github settings', () => {
  it('returns everything OFF for a project that was never configured', async () => {
    const res = await h.call('GET', API_PATHS.projectGithubSettings(projectId))
    expect(res.body.settings).toEqual({ isIssueEnabled: false, isPrEnabled: false, labels: [] })
  })

  it('saves settings per project and normalizes labels', async () => {
    const res = await putSettings({ isIssueEnabled: true, baseBranch: ' develop ', labels: ['bug', 'Bug', ' ui '] })
    expect(res.body.settings).toEqual({ isIssueEnabled: true, isPrEnabled: false, baseBranch: 'develop', labels: ['bug', 'ui'] })
    expect((await h.call('GET', API_PATHS.projectGithubSettings(projectId))).body.settings.baseBranch).toBe('develop')
  })

  it.each([
    ['a base branch starting with a dash', { baseBranch: '--force' }],
    ['a label with a comma', { labels: ['a,b'] }],
    ['too many labels', { labels: Array.from({ length: 11 }, (_, i) => `l${i}`) }],
  ])('rejects %s', async (_name, patch) => {
    expect((await putSettings(patch)).status).toBe(400)
  })

  it('requires authentication', async () => {
    expect((await h.call('GET', API_PATHS.projectGithubSettings(projectId), { token: null })).status).toBe(401)
  })
})

describe('with every integration OFF (the default)', () => {
  it('never runs gh or git for create, URL title, Done and retry', async () => {
    const created = await createTask({ createWorktree: true })
    const urlTask = await createTask({ title: ISSUE_URL })
    await moveToDone(created.body.task.id)
    const retry = await h.call('POST', API_PATHS.taskGithubRetry(created.body.task.id))

    expect(urlTask.body.task.title).toBe(ISSUE_URL)
    expect(retry.status).toBe(409)
    expect(fakes.calls).toEqual([])
  })
})

describe('task → Issue', () => {
  it('creates an Issue with the configured labels and stores number and URL', async () => {
    await putSettings({ isIssueEnabled: true, labels: ['Existing', 'new-label'] })
    const res = await createTask()

    expect(res.status).toBe(201)
    expect(res.body.task).toMatchObject({ issueNumber: 7, issueUrl: ISSUE_URL })
    const [create] = fakes.ghCalls('issue create')
    expect(create!.args).toEqual(expect.arrayContaining(['--title=画面を直す', '--body=色を青にする', '--label=Existing', '--label=new-label']))
    expect(fakes.ghCalls('label create').map((call) => call.args.at(-1))).toEqual(['new-label'])
  })

  it('keeps the task and records the error when gh is not installed', async () => {
    await putSettings({ isIssueEnabled: true })
    fakes.fail('gh issue create', new GhError('not_installed', 'x', '', []))
    const res = await createTask()

    expect(res.status).toBe(201)
    expect(res.body.task.githubError).toEqual({ operation: 'issue', message: expect.stringContaining('gh CLI が見つかりません') })
    expect(res.body.task.issueNumber).toBeUndefined()
  })

  it('retries the failed Issue creation and clears the error', async () => {
    await putSettings({ isIssueEnabled: true })
    fakes.fail('gh issue create', new GhError('not_authenticated', 'x', '', []))
    const taskId = (await createTask()).body.task.id

    const retry = await h.call('POST', API_PATHS.taskGithubRetry(taskId))

    expect(retry.status).toBe(200)
    expect(retry.body.task).toMatchObject({ issueNumber: 7 })
    expect(retry.body.task.githubError).toBeUndefined()
  })

  it('does not create an Issue for a task whose PR integration alone is ON', async () => {
    await putSettings({ isPrEnabled: true })
    await createTask()
    expect(fakes.calls).toEqual([])
  })
})

describe('Issue → task', () => {
  beforeEach(async () => { await putSettings({ isIssueEnabled: true }) })

  it('creates the task from the Issue and links it without creating another Issue', async () => {
    const res = await createTask({ title: ` ${ISSUE_URL} `, description: '' })

    expect(res.status).toBe(201)
    expect(res.body.task).toMatchObject({ title: 'Issue のタイトル', description: 'Issue の本文', issueNumber: 7, issueUrl: ISSUE_URL })
    expect(fakes.ghCalls('issue create')).toEqual([])
  })

  it('rejects an Issue of another repository', async () => {
    fakes.setRepo('someone/else')
    const res = await createTask({ title: ISSUE_URL })
    expect(res.status).toBe(400)
    expect(h.services.store.tasks.list()).toHaveLength(0)
  })

  it('rejects an Issue that already is a task', async () => {
    await createTask({ title: ISSUE_URL })
    const res = await createTask({ title: ISSUE_URL })
    expect(res.status).toBe(409)
  })

  it('reports a gh failure as github_error and leaves no task behind', async () => {
    fakes.fail('gh issue view', new GhError('not_authenticated', 'x', '', []))
    const res = await createTask({ title: ISSUE_URL })
    expect(res.status).toBe(422)
    expect(res.body.error.code).toBe('github_error')
    expect(h.services.store.tasks.list()).toHaveLength(0)
  })

  it('treats a URL of another host as a plain title', async () => {
    const res = await createTask({ title: 'https://example.com/octo/repo/issues/7' })
    expect(res.body.task.title).toBe('https://example.com/octo/repo/issues/7')
    expect(fakes.ghCalls('issue view')).toEqual([])
  })
})

describe('Done → PR', () => {
  beforeEach(async () => { await putSettings({ isPrEnabled: true, labels: ['Existing'] }) })

  const createWorktreeTask = async (body: Record<string, unknown> = {}) => (await createTask({ createWorktree: true, ...body })).body.task as Task

  it('pushes the branch and opens a PR against the default branch with description and Closes #n', async () => {
    await putSettings({ isPrEnabled: true, isIssueEnabled: true, labels: ['Existing'] })
    const task = await createWorktreeTask()
    expect(task.issueNumber).toBe(7)

    const res = await moveToDone(task.id)

    expect(res.status).toBe(200)
    const [push] = fakes.gitCalls('push')
    expect(push!.args).toEqual(['push', 'origin', `refs/heads/${task.branch}:refs/heads/${task.branch}`])
    const [create] = fakes.ghCalls('pr create')
    expect(create!.args).toEqual(expect.arrayContaining([
      '--base=main', `--head=${task.branch}`, '--title=画面を直す', '--label=Existing',
    ]))
    const body = create!.args.find((arg) => arg.startsWith('--body='))!
    expect(body).toContain('色を青にする')
    expect(body).toContain('Closes #7')
    expect(taskOf(task.id).prUrl).toBe('https://github.com/octo/repo/pull/9')
    expect(h.events.some((event) => event.type === 'task:updated' && event.task.prUrl !== undefined)).toBe(true)
  })

  it('omits Closes when the task has no Issue, and uses the configured base branch', async () => {
    await putSettings({ isPrEnabled: true, baseBranch: 'develop' })
    const task = await createWorktreeTask()
    await moveToDone(task.id)

    const [create] = fakes.ghCalls('pr create')
    expect(create!.args).toContain('--base=develop')
    expect(create!.args.find((arg) => arg.startsWith('--body='))).not.toContain('Closes')
    expect(fakes.ghCalls('repo view').some((call) => call.args.some((arg) => arg.includes('defaultBranchRef')))).toBe(false)
  })

  it('opens a PR only for the parent task, not for its children', async () => {
    const parent = await createWorktreeTask({ title: '親' })
    const child = h.services.store.tasks.create({
      projectId, title: '子', parentId: parent.id, role: 'worker', branch: 'task/child-1234', worktreePath: path.join(h.root, 'x'),
    })

    await moveToDone(child.id)
    expect(fakes.calls).toEqual([])

    await moveToDone(parent.id)
    expect(fakes.ghCalls('pr create')).toHaveLength(1)
  })

  it('does not open a second PR when the task goes back and into Done again', async () => {
    const task = await createWorktreeTask()
    await moveToDone(task.id)
    await h.call('POST', API_PATHS.taskMove(task.id), { body: { column: 'todo', order: 0 } })
    await moveToDone(task.id)
    expect(fakes.ghCalls('pr create')).toHaveLength(1)
  })

  it('reuses an already open PR for the branch', async () => {
    const task = await createWorktreeTask()
    fakes.setOpenPr('https://github.com/octo/repo/pull/3')
    await moveToDone(task.id)
    expect(taskOf(task.id).prUrl).toBe('https://github.com/octo/repo/pull/3')
    expect(fakes.ghCalls('pr create')).toEqual([])
  })

  describe('when something fails', () => {
    it('records the push error without blocking the move to Done', async () => {
      const task = await createWorktreeTask()
      fakes.fail('git push', Object.assign(new Error('push failed'), { stderr: 'fatal: could not read from remote\n' }))

      const res = await moveToDone(task.id)

      expect(res.status).toBe(200)
      expect(res.body.task.column).toBe('done')
      expect(taskOf(task.id).column).toBe('done')
      expect(taskOf(task.id).githubError).toEqual({ operation: 'pr', message: 'fatal: could not read from remote' })
      expect(fakes.ghCalls('pr create')).toEqual([])
    })

    it('records a PR creation failure and a retry opens the PR', async () => {
      const task = await createWorktreeTask()
      fakes.fail('gh pr create', new GhError('failed', 'x', 'GraphQL: No commits between main and the branch\n', []))
      await moveToDone(task.id)
      expect(taskOf(task.id).githubError?.message).toContain('No commits between')

      const retry = await h.call('POST', API_PATHS.taskGithubRetry(task.id))

      expect(retry.status).toBe(200)
      expect(retry.body.task.prUrl).toBe('https://github.com/octo/repo/pull/9')
      expect(retry.body.task.githubError).toBeUndefined()
    })

    it('shows a login hint when gh is not authenticated', async () => {
      const task = await createWorktreeTask()
      fakes.fail('gh pr create', new GhError('not_authenticated', 'x', '', []))
      await moveToDone(task.id)
      expect(taskOf(task.id).githubError?.message).toContain('gh auth login')
    })

    it('records an error for a task that has no branch', async () => {
      const task = await createWorktreeTask({ createWorktree: false })
      await moveToDone(task.id)
      expect(taskOf(task.id).githubError?.operation).toBe('pr')
      expect(fakes.calls).toEqual([])
    })

    it('refuses to retry when nothing failed', async () => {
      const task = await createWorktreeTask()
      expect((await h.call('POST', API_PATHS.taskGithubRetry(task.id))).status).toBe(409)
    })
  })

  describe('media', () => {
    it('puts images on a dedicated branch and embeds commit-pinned URLs in the PR body', async () => {
      const task = await createWorktreeTask()
      const media = await h.services.media.save({ taskId: task.id, source: 'capture', extension: '.png', content: PNG_BYTES })

      await moveToDone(task.id)

      const [blob] = fakes.gitCalls('hash-object')
      expect(Buffer.from(blob!.input as Buffer).equals(PNG_BYTES)).toBe(true)
      const mediaPush = fakes.gitCalls('push').find((call) => call.args[2]?.includes('soma-kanban-media/'))
      expect(mediaPush!.args[2]).toBe(`+${COMMIT_SHA}:refs/heads/soma-kanban-media/${task.id.slice(0, 8)}`)
      const body = fakes.ghCalls('pr create')[0]!.args.find((arg) => arg.startsWith('--body='))!
      expect(body).toContain(`![スクリーンショット](https://github.com/octo/repo/blob/${COMMIT_SHA}/${task.id}/1-capture.png?raw=true)`)
      expect(media.taskId).toBe(task.id)
    })

    it('creates the PR without a media branch when the task has no media', async () => {
      const task = await createWorktreeTask()
      await moveToDone(task.id)
      expect(fakes.gitCalls('commit-tree')).toEqual([])
      expect(fakes.gitCalls('push')).toHaveLength(1)
    })

    it('does not touch the base branch or the task branch for the media commit', async () => {
      const task = await createWorktreeTask()
      await h.services.media.save({ taskId: task.id, source: 'capture', extension: '.png', content: PNG_BYTES })
      await moveToDone(task.id)
      const refs = fakes.gitCalls('push').map((call) => call.args[2])
      expect(refs.filter((ref) => !ref!.includes('soma-kanban-media/'))).toEqual([`refs/heads/${task.branch}:refs/heads/${task.branch}`])
    })
  })
})

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { API_PATHS, FINISH_HEAD_MISMATCH_MESSAGE, isFinishPreview, type Project, type Task } from '@soma-kanban/shared'
import { createHarness, git, initRepo, useIsolatedGit, type Harness } from '../http/routes/test-harness.js'
import { FINISH_ERROR_MESSAGES, assertPushableBranch } from './finish.js'

beforeAll(useIsolatedGit)

const PR_URL = 'https://github.com/example/repo/pull/7'
const POLL_INTERVAL_MS = 20
const POLL_TIMEOUT_MS = 8000

// 実際の GitHub に触れないよう、PATH の先頭に置く gh の代役。呼ばれた引数をログに残し、環境変数で挙動を変える
const GH_STUB = `#!/bin/sh
echo "$@" >> "$STUB_GH_LOG"
if [ "$1" = "auth" ]; then
  if [ -n "$STUB_GH_AUTH_HOLD_DIR" ]; then
    touch "$STUB_GH_AUTH_HOLD_DIR/started"
    while [ ! -f "$STUB_GH_AUTH_HOLD_DIR/release" ]; do sleep 0.02; done
  fi
  [ "$STUB_GH_AUTH" = "fail" ] && exit 1
  exit 0
fi
if [ "$1" = "pr" ]; then
  if [ -n "$STUB_GH_HOLD_DIR" ]; then
    touch "$STUB_GH_HOLD_DIR/started"
    while [ ! -f "$STUB_GH_HOLD_DIR/release" ]; do sleep 0.02; done
  fi
  [ "$STUB_GH_PR_FAIL" = "1" ] && { echo "boom: $PWD token=secret" >&2; exit 1; }
  echo "${PR_URL}"
  exit 0
fi
exit 2
`

let h: Harness
let remote: string
let stubDir: string
let ghLog: string
let task: Task
let originalPath: string | undefined
const touchedEnv = ['STUB_GH_LOG', 'STUB_GH_AUTH', 'STUB_GH_PR_FAIL', 'STUB_GH_HOLD_DIR', 'STUB_GH_AUTH_HOLD_DIR'] as const

const ghCalls = (): string[] => (fs.existsSync(ghLog) ? fs.readFileSync(ghLog, 'utf8').split('\n').filter((line) => line !== '') : [])
const remoteHas = (branch: string): boolean => {
  try {
    execFileSync('git', ['--git-dir', remote, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
const remoteRefs = (): string =>
  execFileSync('git', ['--git-dir', remote, 'for-each-ref', '--format=%(refname) %(objectname)'], { encoding: 'utf8' })
const worktreeOf = (): string => task.worktreePath!
const headOf = (): string => git(worktreeOf(), 'rev-parse', 'HEAD')
const commitInWorktree = (name: string): void => {
  fs.writeFileSync(path.join(worktreeOf(), name), `${name}\n`)
  git(worktreeOf(), 'add', '-A')
  git(worktreeOf(), 'commit', '-q', '-m', `add ${name}`)
}
const taskNow = (): Task => h.services.store.tasks.get(task.id)!
const finish = (expectedHead: string) => h.call('POST', API_PATHS.taskFinish(task.id), { body: { expectedHead } })
const preview = () => h.call('GET', API_PATHS.taskFinishPreview(task.id))

async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + POLL_TIMEOUT_MS
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
  }
}

beforeEach(async () => {
  h = createHarness()
  stubDir = path.join(h.root, 'stub-bin')
  fs.mkdirSync(stubDir)
  fs.writeFileSync(path.join(stubDir, 'gh'), GH_STUB, { mode: 0o755 })
  ghLog = path.join(h.root, 'gh.log')
  originalPath = process.env.PATH
  process.env.PATH = `${stubDir}${path.delimiter}${originalPath ?? ''}`
  process.env.STUB_GH_LOG = ghLog

  remote = path.join(h.root, 'remote.git')
  fs.mkdirSync(remote)
  git(remote, 'init', '-q', '--bare', '-b', 'main')
  const repo = initRepo(path.join(h.root, 'proj'))
  git(repo, 'remote', 'add', 'origin', remote)
  git(repo, 'push', '-q', 'origin', 'main')
  const project: Project = (await h.call('POST', API_PATHS.projects, { body: { path: repo } })).body.project
  task = (await h.call('POST', API_PATHS.tasks, { body: { projectId: project.id, title: 'Fix the thing', description: 'details', createWorktree: true } })).body.task
  commitInWorktree('feature.txt')
})

afterEach(async () => {
  process.env.PATH = originalPath
  for (const key of touchedEnv) delete process.env[key]
  await h.close()
})

describe('finish preview', () => {
  it('returns branch, base, commit count, diff stat and HEAD when gh is ready', async () => {
    const res = await preview()

    expect(res.status).toBe(200)
    expect(isFinishPreview(res.body)).toBe(true)
    expect(res.body).toMatchObject({ branch: task.branch, baseBranch: 'main', commitCount: 1, headSha: headOf(), canCreatePr: true })
    expect(res.body.diffStat).toContain('feature.txt')
  })

  it('blocks PR creation with a fixed reason when gh is not logged in', async () => {
    process.env.STUB_GH_AUTH = 'fail'

    const res = await preview()

    expect(res.body).toMatchObject({ canCreatePr: false, blockedReason: expect.stringContaining('ログイン') })
  })

  it('blocks PR creation when gh is not installed', async () => {
    const gitOnlyDir = path.join(h.root, 'git-only-bin')
    fs.mkdirSync(gitOnlyDir)
    fs.symlinkSync(execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), path.join(gitOnlyDir, 'git'))
    process.env.PATH = gitOnlyDir

    const res = await preview()

    expect(res.body).toMatchObject({ canCreatePr: false, blockedReason: expect.stringContaining('gh が見つかりません') })
  })

  it('blocks PR creation when there are no commits beyond the base', async () => {
    git(worktreeOf(), 'reset', '-q', '--hard', 'main')

    const res = await preview()

    expect(res.body).toMatchObject({ commitCount: 0, canCreatePr: false })
  })
})

describe('finish preview with a different checkout', () => {
  it('reports the Task.branch tip and blocks PR creation when another branch is checked out', async () => {
    const taskHead = headOf()
    git(worktreeOf(), 'checkout', '-q', '-b', 'task/other')
    commitInWorktree('other.txt')

    const res = await preview()

    expect(res.body).toMatchObject({ headSha: taskHead, commitCount: 1, canCreatePr: false, blockedReason: expect.stringContaining('別のブランチ') })
    expect(res.body.diffStat).not.toContain('other.txt')
  })
})

describe('finish', () => {
  it('pushes the task branch, creates the PR, returns its URL and moves the task to done', async () => {
    const head = headOf()

    const res = await finish(head)

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ mode: 'pr', prUrl: PR_URL })
    expect(git(remote, 'rev-parse', `refs/heads/${task.branch}`)).toBe(head)
    expect(ghCalls().at(-1)).toContain(`pr create --base main --head ${task.branch} --title=`)
    expect(taskNow().column).toBe('done')
  })

  it('returns 409 head_mismatch and publishes nothing when HEAD moved after the preview', async () => {
    const confirmedHead = headOf()
    commitInWorktree('late.txt')

    const res = await finish(confirmedHead)

    expect(res.status).toBe(409)
    expect(res.body.error).toEqual({ code: 'conflict', message: FINISH_HEAD_MISMATCH_MESSAGE })
    expect(remoteHas(task.branch!)).toBe(false)
    expect(ghCalls().filter((call) => call.startsWith('pr'))).toEqual([])
    expect(taskNow().column).not.toBe('done')
  })

  it.each([
    'main', 'master', 'develop', 'orch/flow', 'release/1.0', '-evil', '--upload-pack=x', 'a..b', '',
    'feature/not-a-task', 'tasks/x', 'task-x', 'task/',
  ])(
    'rejects the branch %j before running push or gh',
    async (branch) => {
      h.services.store.tasks.update(task.id, { branch })
      const refsBefore = remoteRefs()

      const res = await finish(headOf())

      expect(res.status).toBe(400)
      expect(res.body.error.message).toBe(FINISH_ERROR_MESSAGES.invalid_branch)
      expect(remoteRefs()).toBe(refsBefore)
      expect(ghCalls()).toEqual([])
    },
  )

  it('refuses when the worktree has a different branch checked out than Task.branch', async () => {
    git(worktreeOf(), 'checkout', '-q', '-b', 'task/other')
    h.services.store.tasks.update(task.id, { branch: 'task/claimed' })

    const res = await finish(headOf())

    expect(res.status).toBe(400)
    expect(remoteHas('task/claimed')).toBe(false)
    expect(remoteHas('task/other')).toBe(false)
  })

  it('does not push anything when the branch is rejected, checked by a ref name that does not exist on the remote', async () => {
    h.services.store.tasks.update(task.id, { branch: 'feature/never-pushed' })

    await finish(headOf())

    expect(remoteHas('feature/never-pushed')).toBe(false)
  })

  it('refuses the base branch itself even when it has the task/ prefix', async () => {
    git(path.join(h.root, 'proj'), 'branch', 'task/base-like')
    git(path.join(h.root, 'proj'), 'push', '-q', 'origin', 'task/base-like')
    git(path.join(h.root, 'proj'), 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/task/base-like')
    git(worktreeOf(), 'checkout', '-q', '-B', 'task/base-like')
    h.services.store.tasks.update(task.id, { branch: 'task/base-like' })
    const refsBefore = remoteRefs()

    const res = await finish(headOf())

    expect(res.status).toBe(400)
    expect(remoteRefs()).toBe(refsBefore)
    expect(ghCalls().filter((call) => call.startsWith('pr'))).toEqual([])
  })

  it('does not push commits added after the HEAD check', async () => {
    const holdDir = path.join(h.root, 'auth-hold')
    fs.mkdirSync(holdDir)
    process.env.STUB_GH_AUTH_HOLD_DIR = holdDir
    const confirmedHead = headOf()

    const pending = finish(confirmedHead)
    await waitFor(() => fs.existsSync(path.join(holdDir, 'started')))
    commitInWorktree('late.txt')
    fs.writeFileSync(path.join(holdDir, 'release'), '')
    const res = await pending

    expect(res.status).toBe(200)
    expect(git(remote, 'rev-parse', `refs/heads/${task.branch}`)).toBe(confirmedHead)
    expect(headOf()).not.toBe(confirmedHead)
  })

  it('rejects a repeated finish after success without running push or gh again', async () => {
    const head = headOf()
    await finish(head)
    const ghCallCount = ghCalls().length
    const refsBefore = remoteRefs()

    const res = await finish(head)

    expect(res.status).toBe(409)
    expect(res.body.error.message).toBe(FINISH_ERROR_MESSAGES.already_done)
    expect(ghCalls()).toHaveLength(ghCallCount)
    expect(remoteRefs()).toBe(refsBefore)
  })

  it('releases the lock after a push failure so a retry can succeed', async () => {
    const proj = path.join(h.root, 'proj')
    git(proj, 'remote', 'set-url', 'origin', path.join(h.root, 'missing-remote.git'))
    const head = headOf()
    expect((await finish(head)).status).toBe(422)
    git(proj, 'remote', 'set-url', 'origin', remote)

    const retry = await finish(head)

    expect(retry.status).toBe(200)
    expect(git(remote, 'rev-parse', `refs/heads/${task.branch}`)).toBe(head)
  })

  it('stops with a fixed message and does not push when gh is not installed', async () => {
    const gitOnlyDir = path.join(h.root, 'git-only-bin')
    fs.mkdirSync(gitOnlyDir)
    fs.symlinkSync(execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), path.join(gitOnlyDir, 'git'))
    process.env.PATH = gitOnlyDir

    const res = await finish(headOf())

    expect(res.status).toBe(422)
    expect(res.body.error.message).toBe(FINISH_ERROR_MESSAGES.cannot_create_pr)
    expect(remoteHas(task.branch!)).toBe(false)
    expect(taskNow().column).not.toBe('done')
  })

  it('stops without pushing when gh is not logged in', async () => {
    process.env.STUB_GH_AUTH = 'fail'

    const res = await finish(headOf())

    expect(res.status).toBe(422)
    expect(res.body.error.message).toBe(FINISH_ERROR_MESSAGES.cannot_create_pr)
    expect(remoteHas(task.branch!)).toBe(false)
  })

  it('returns a fixed message without paths when push fails, and does not create a PR', async () => {
    git(path.join(h.root, 'proj'), 'remote', 'set-url', 'origin', path.join(h.root, 'missing-remote.git'))

    const res = await finish(headOf())

    expect(res.status).toBe(422)
    expect(res.body.error.message).toBe(FINISH_ERROR_MESSAGES.push_failed)
    expect(JSON.stringify(res.body)).not.toContain(h.root)
    expect(ghCalls().filter((call) => call.startsWith('pr'))).toEqual([])
    expect(taskNow().column).not.toBe('done')
  })

  it('hides gh output when PR creation fails and keeps the task out of done', async () => {
    process.env.STUB_GH_PR_FAIL = '1'

    const res = await finish(headOf())

    expect(res.status).toBe(422)
    expect(res.body.error.message).toBe(FINISH_ERROR_MESSAGES.pr_failed)
    expect(JSON.stringify(res.body)).not.toMatch(/secret|boom/)
    expect(taskNow().column).not.toBe('done')
  })

  it('rejects a second finish for the same task while the first is running', async () => {
    const holdDir = path.join(h.root, 'hold')
    fs.mkdirSync(holdDir)
    process.env.STUB_GH_HOLD_DIR = holdDir
    const head = headOf()

    const first = finish(head)
    await waitFor(() => fs.existsSync(path.join(holdDir, 'started')))
    const second = await finish(head)
    fs.writeFileSync(path.join(holdDir, 'release'), '')
    const firstResult = await first

    expect(second.status).toBe(409)
    expect(second.body.error.message).toBe(FINISH_ERROR_MESSAGES.busy)
    expect(firstResult.status).toBe(200)
    expect(ghCalls().filter((call) => call.startsWith('pr create'))).toHaveLength(1)
  })

  it('rejects a non-hash expectedHead and a task without a work branch', async () => {
    expect((await finish('not-a-hash')).status).toBe(400)
    h.services.store.tasks.update(task.id, { branch: undefined })
    expect((await finish(headOf())).status).toBe(400)
  })
})

describe('assertPushableBranch', () => {
  it('accepts a normal task branch', () => {
    expect(() => assertPushableBranch('task/fix-the-thing-ab12cd34')).not.toThrow()
  })
})

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { API_PATHS, FINISH_HEAD_MISMATCH_MESSAGE, type Project, type Task } from '@soma-kanban/shared'
import { createHarness, git, initRepo, useIsolatedGit, type Harness } from '../http/routes/test-harness.js'
import { MERGE_BLOCKED_REASONS } from './finish-merge.js'
import { FINISH_ERROR_MESSAGES } from './finish.js'

beforeAll(useIsolatedGit)

let h: Harness
let repo: string
let remote: string
let project: Project
let task: Task

const worktreeOf = (): string => task.worktreePath!
const commitFile = (dir: string, name: string, content = `${name}\n`): void => {
  fs.writeFileSync(path.join(dir, name), content)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', `add ${name}`)
}
const localMain = (): string => git(repo, 'rev-parse', 'refs/heads/main')
const remoteMain = (): string => git(remote, 'rev-parse', 'refs/heads/main')
const taskHead = (): string => git(worktreeOf(), 'rev-parse', 'HEAD')
const preview = () => h.call('GET', API_PATHS.taskFinishPreview(task.id))
const finish = (expectedHead = taskHead()) => h.call('POST', API_PATHS.taskFinish(task.id), { body: { expectedHead } })
const setMode = (finishMode: unknown) => h.call('PATCH', API_PATHS.project(project.id), { body: { finishMode } })

/** 失敗系の共通の期待: base もタスクも動かず、worktree と MERGE_HEAD が増えない */
function snapshot() {
  const state = () => ({
    local: localMain(),
    remote: remoteMain(),
    worktrees: git(repo, 'worktree', 'list', '--porcelain'),
    status: git(repo, 'status', '--porcelain'),
    column: h.services.store.tasks.get(task.id)!.column,
    mergeHeads: fs.readdirSync(path.join(repo, '.git'), { recursive: true }).filter((file) => String(file).endsWith('MERGE_HEAD')),
  })
  return { before: state(), state }
}

beforeEach(async () => {
  h = createHarness()
  remote = path.join(h.root, 'remote.git')
  fs.mkdirSync(remote)
  git(remote, 'init', '-q', '--bare', '-b', 'main')
  repo = initRepo(path.join(h.root, 'proj'))
  git(repo, 'config', 'user.name', 'test')
  git(repo, 'config', 'user.email', 'test@example.com')
  git(repo, 'remote', 'add', 'origin', remote)
  git(repo, 'push', '-q', 'origin', 'main')
  project = (await h.call('POST', API_PATHS.projects, { body: { path: repo } })).body.project
  task = (await h.call('POST', API_PATHS.tasks, { body: { projectId: project.id, title: 'Fix', createWorktree: true } })).body.task
  commitFile(worktreeOf(), 'feature.txt')
  // base がどこにも checkout されていない状態を既定にする
  git(repo, 'checkout', '-q', '-b', 'parking')
  await setMode('merge')
})

afterEach(async () => {
  await h.close()
})

describe('project finishMode', () => {
  it('defaults to pr, is changed by PATCH, and keeps isActive', async () => {
    expect((await setMode('pr')).body.project).toMatchObject({ finishMode: 'pr', isActive: true })

    expect((await setMode('merge')).body.project).toMatchObject({ finishMode: 'merge', isActive: true })
  })

  it.each(['rebase', '', null, 1])('rejects finishMode %j with 400', async (finishMode) => {
    expect((await setMode(finishMode)).status).toBe(400)
    expect(h.services.store.projects.get(project.id)!.finishMode).toBe('merge')
  })
})

describe('merge finish', () => {
  it('creates a --no-ff merge, pushes base, advances the local base and moves the task to done', async () => {
    const base = localMain()
    const head = taskHead()
    expect((await preview()).body).toMatchObject({ mode: 'merge', baseBranch: 'main', commitCount: 1, canCreatePr: true })

    const res = await finish(head)

    expect(res.body).toEqual({ mode: 'merge', mergedSha: remoteMain(), baseBranch: 'main', isLocalBaseUpdated: true })
    expect(localMain()).toBe(remoteMain())
    expect(git(repo, 'rev-list', '--parents', '-n', '1', 'main').split(' ').slice(1)).toEqual([base, head])
    expect(h.services.store.tasks.get(task.id)!.column).toBe('done')
  })

  it('reports a conflict in the preview and changes nothing on finish', async () => {
    commitFile(worktreeOf(), 'a.txt', 'from task\n')
    git(repo, 'checkout', '-q', 'main')
    commitFile(repo, 'a.txt', 'from base\n')
    git(repo, 'push', '-q', 'origin', 'main')
    git(repo, 'checkout', '-q', 'parking')
    const { before, state } = snapshot()

    expect((await preview()).body).toMatchObject({ canCreatePr: false, blockedReason: MERGE_BLOCKED_REASONS.conflict })
    const res = await finish()

    expect(res.status).toBe(422)
    expect(res.body.error.message).toBe(MERGE_BLOCKED_REASONS.conflict)
    expect(state()).toEqual(before)
  })

  it('pushes while base is checked out, without touching the local ref or that working tree', async () => {
    const other = path.join(h.root, 'other')
    git(repo, 'worktree', 'add', '-q', other, 'main')
    fs.writeFileSync(path.join(other, 'a.txt'), 'uncommitted\n')
    const base = localMain()
    const status = git(other, 'status', '--porcelain')
    expect((await preview()).body).toMatchObject({ canCreatePr: true })

    const res = await finish()

    expect(res.body).toEqual({ mode: 'merge', mergedSha: remoteMain(), baseBranch: 'main', isLocalBaseUpdated: false })
    expect(remoteMain()).not.toBe(base)
    expect(localMain()).toBe(base)
    expect(git(other, 'status', '--porcelain')).toBe(status)
    expect(fs.readFileSync(path.join(other, 'a.txt'), 'utf8')).toBe('uncommitted\n')
    expect(fs.existsSync(path.join(other, 'feature.txt'))).toBe(false)
  })

  it('does not move a base that is being rebased', async () => {
    const rebaseDir = path.join(repo, '.git', 'rebase-merge')
    fs.mkdirSync(rebaseDir)
    fs.writeFileSync(path.join(rebaseDir, 'head-name'), 'refs/heads/main\n')
    const base = localMain()
    await preview()

    const res = await finish()

    expect(res.body).toMatchObject({ isLocalBaseUpdated: false })
    expect(localMain()).toBe(base)
  })

  it('reports isLocalBaseUpdated=false when the local base cannot be updated', async () => {
    fs.writeFileSync(path.join(repo, '.git', 'refs', 'heads', 'main.lock'), '')
    const base = localMain()
    await preview()

    const res = await finish()

    expect(res.body).toMatchObject({ mode: 'merge', isLocalBaseUpdated: false })
    expect(localMain()).toBe(base)
    expect(remoteMain()).not.toBe(base)
  })

  it('returns 409 when base advanced on both sides after the preview', async () => {
    await preview()
    git(repo, 'checkout', '-q', 'main')
    commitFile(repo, 'later.txt')
    git(repo, 'push', '-q', 'origin', 'main')
    git(repo, 'checkout', '-q', 'parking')
    const { before, state } = snapshot()

    const res = await finish()

    expect(res.status).toBe(409)
    expect(res.body.error.message).toBe(FINISH_HEAD_MISMATCH_MESSAGE)
    expect(state()).toEqual(before)
  })

  it.each(['union', 'evil'])('ignores an untracked .gitattributes in the task worktree (merge=%s)', async (driver) => {
    const marker = path.join(h.root, 'driver-ran')
    git(repo, 'config', 'merge.evil.driver', `touch '${marker}'`)
    commitFile(worktreeOf(), 'a.txt', 'from task\n')
    git(repo, 'checkout', '-q', 'main')
    commitFile(repo, 'a.txt', 'from base\n')
    git(repo, 'push', '-q', 'origin', 'main')
    git(repo, 'checkout', '-q', 'parking')
    fs.writeFileSync(path.join(worktreeOf(), '.gitattributes'), `a.txt merge=${driver}\n`)
    const { before, state } = snapshot()

    expect((await preview()).body).toMatchObject({ canCreatePr: false, blockedReason: MERGE_BLOCKED_REASONS.conflict })
    const res = await finish()

    expect(res.body.error.message).toBe(MERGE_BLOCKED_REASONS.conflict)
    expect(fs.existsSync(marker)).toBe(false)
    expect(state()).toEqual(before)
  })

  it('pushes no tags even with push.followTags', async () => {
    git(repo, 'config', 'push.followTags', 'true')
    git(worktreeOf(), 'tag', '-a', '-m', 'tag', 'secret-tag')
    await preview()

    const res = await finish()

    expect(res.status).toBe(200)
    expect(git(remote, 'tag', '--list')).toBe('')
  })

  it('keeps the local base and returns a fixed message when the push is rejected', async () => {
    fs.writeFileSync(path.join(remote, 'hooks', 'pre-receive'), '#!/bin/sh\necho "token=secret" >&2\nexit 1\n', { mode: 0o755 })
    await preview()
    const { before, state } = snapshot()

    const res = await finish()

    expect(res.status).toBe(422)
    expect(res.body.error.message).toBe(FINISH_ERROR_MESSAGES.push_failed)
    expect(JSON.stringify(res.body)).not.toMatch(/secret/)
    expect(JSON.stringify(res.body)).not.toContain(h.root)
    expect(state()).toEqual(before)
  })

  it.each(['hooks directory', 'relative core.hooksPath', 'configured hooks'])('runs no repository hook (%s)', async (kind) => {
    const log = path.join(h.root, 'hooks.log')
    // 失敗する hook にして、動いていれば完了処理も失敗するようにする
    const script = `#!/bin/sh\necho "$0" >> '${log}'\nexit 1\n`
    const names = [
      'pre-push', 'reference-transaction', 'pre-merge-commit', 'prepare-commit-msg', 'commit-msg',
      'post-merge', 'post-commit', 'post-checkout', 'post-index-change', 'pre-auto-gc',
    ]
    await preview()
    const head = taskHead()
    if (kind === 'configured hooks') {
      const command = path.join(h.root, 'configured-hook.sh')
      fs.writeFileSync(command, script, { mode: 0o755 })
      for (const name of names) {
        git(repo, 'config', `hook.mark-${name}.command`, command)
        git(repo, 'config', `hook.mark-${name}.event`, name)
      }
    } else {
      // 相対の core.hooksPath は、作業ブランチ側のファイルが hook になる構成
      const dir = kind === 'hooks directory' ? path.join(repo, '.git', 'hooks') : path.join(worktreeOf(), '.git-hooks')
      fs.mkdirSync(dir, { recursive: true })
      for (const name of names) fs.writeFileSync(path.join(dir, name), script, { mode: 0o755 })
      if (kind === 'relative core.hooksPath') git(repo, 'config', 'core.hooksPath', '.git-hooks')
    }

    const res = await finish(head)

    expect(res.body).toMatchObject({ mode: 'merge', isLocalBaseUpdated: true })
    expect(fs.existsSync(log)).toBe(false)
  })

  it('blocks and changes nothing when git cannot do merge-tree --write-tree', async () => {
    // 古い git の代役: merge-tree だけ usage エラーにして、他は本物へ渡す
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
    const stubDir = path.join(h.root, 'old-git')
    fs.mkdirSync(stubDir)
    fs.writeFileSync(
      path.join(stubDir, 'git'),
      `#!/bin/sh\nfor arg in "$@"; do [ "$arg" = merge-tree ] && exit 129; done\nexec '${realGit}' "$@"\n`,
      { mode: 0o755 },
    )
    const originalPath = process.env.PATH
    const { before, state } = snapshot()
    try {
      process.env.PATH = `${stubDir}${path.delimiter}${originalPath ?? ''}`

      expect((await preview()).body).toMatchObject({ canCreatePr: false, blockedReason: MERGE_BLOCKED_REASONS.unmergeable })
      expect((await finish()).body.error.message).toBe(MERGE_BLOCKED_REASONS.unmergeable)
    } finally {
      process.env.PATH = originalPath
    }
    expect(state()).toEqual(before)
  })

  it.each([
    ['ahead of', () => git(repo, 'update-ref', 'refs/heads/main', git(repo, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', 'local'))],
    ['behind', () => git(remote, 'update-ref', 'refs/heads/main', git(remote, '-c', 'user.name=t', 'commit-tree', 'main^{tree}', '-p', 'main', '-m', 'remote'))],
  ])('refuses when the local base is %s the remote', async (_label, diverge) => {
    diverge()
    await preview()
    const { before, state } = snapshot()

    const res = await finish()

    expect(res.body.error.message).toBe(MERGE_BLOCKED_REASONS.outOfSync)
    expect(state()).toEqual(before)
  })

  it('refuses when there is no commit to merge', async () => {
    git(worktreeOf(), 'reset', '-q', '--hard', 'main')

    expect((await preview()).body).toMatchObject({ canCreatePr: false, blockedReason: MERGE_BLOCKED_REASONS.noCommits })
  })

  it('refuses when HEAD moved after the preview', async () => {
    const confirmed = taskHead()
    await preview()
    commitFile(worktreeOf(), 'late.txt')
    const { before, state } = snapshot()

    const res = await finish(confirmed)

    expect(res.body.error.message).toBe(FINISH_HEAD_MISMATCH_MESSAGE)
    expect(state()).toEqual(before)
  })

  it('does not merge when the mode changed after a PR preview', async () => {
    await setMode('pr')
    await preview()
    await setMode('merge')
    const { before, state } = snapshot()

    const res = await finish()

    expect(res.status).toBe(409)
    expect(res.body.error.message).toBe(FINISH_HEAD_MISMATCH_MESSAGE)
    expect(state()).toEqual(before)
  })

  it('does not merge without a preview', async () => {
    const { before, state } = snapshot()

    const res = await finish()

    expect(res.status).toBe(409)
    expect(state()).toEqual(before)
  })
})

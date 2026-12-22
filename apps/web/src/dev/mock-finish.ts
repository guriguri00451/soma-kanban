import type { FinishMode, Project } from '@soma-kanban/shared'

export type FinishMockScenario =
  | 'ok'
  | 'no-gh'
  | 'mismatch'
  | 'already-done'
  | 'slow'
  | 'merge'
  | 'merge-pull'
  | 'merge-mismatch'
  | 'merge-blocked'
  | 'merge-failed'

const MOCK_FINISH_HEAD = 'a'.repeat(40)
const MOCK_FINISH_NEXT_HEAD = 'b'.repeat(40)
const MOCK_MERGED_SHA = 'c0ffee1'.padEnd(40, '0')
const SLOW_DELAY_MS = 3000

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/**
 * 完了処理の確認用。finish-preview / finish だけを受け、他は元の fetch に流す。
 * mismatch 系は 1 回目の finish だけ 409（head_mismatch）にして、取り直したプレビューの HEAD を進める。
 * merge 系は見出しと設定も揃うように、全プロジェクトを merge モードにする
 */
export async function installFinishMock(scenario: FinishMockScenario): Promise<void> {
  const original = globalThis.fetch
  const mode: FinishMode = scenario.startsWith('merge') ? 'merge' : 'pr'
  let head = MOCK_FINISH_HEAD
  let hasMismatched = false

  const blockedReason =
    scenario === 'no-gh'
      ? 'PR を作れません（gh が見つかりません）'
      : scenario === 'merge-blocked'
        ? 'ローカルとリモートの main が一致しないためマージできません'
        : undefined

  async function finish(taskPath: string): Promise<Response> {
    if (scenario === 'slow') await new Promise((resolve) => setTimeout(resolve, SLOW_DELAY_MS))
    if (scenario === 'already-done') return reply(409, { error: { code: 'conflict', message: 'このタスクは完了処理が済んでいます' } })
    if (scenario === 'merge-failed') return reply(422, { error: { code: 'git_error', message: 'push に失敗しました' } })
    if (scenario.endsWith('mismatch') && !hasMismatched) {
      hasMismatched = true
      head = MOCK_FINISH_NEXT_HEAD
      return reply(409, { error: { code: 'conflict', message: 'head_mismatch' } })
    }
    // 本物のサーバと同じく、成功したタスクは完了列へ移す
    await original(`${taskPath}/move`, { method: 'POST', body: JSON.stringify({ column: 'done', order: 0 }) })
    if (mode === 'pr') return reply(200, { mode, prUrl: 'https://github.com/example/repo/pull/42' })
    return reply(200, { mode, mergedSha: MOCK_MERGED_SHA, baseBranch: 'main', isLocalBaseUpdated: scenario !== 'merge-pull' })
  }

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://mock.local')
    const method = (init?.method ?? 'GET').toUpperCase()
    const match = /^(\/api\/tasks\/[^/]+)\/(finish-preview|finish)$/.exec(pathname)
    if (match?.[2] === 'finish-preview' && method === 'GET') {
      return reply(200, {
        mode,
        branch: 'task/contact-form',
        baseBranch: 'main',
        commitCount: 3,
        diffStat: ' src/form.ts   | 24 ++++++++++++++++--------\n src/form.test.ts | 41 +++++++++++++++++++++++++++++++++++++++++\n 2 files changed, 55 insertions(+), 10 deletions(-)',
        headSha: head,
        canCreatePr: blockedReason === undefined,
        ...(blockedReason === undefined ? {} : { blockedReason }),
      })
    }
    if (match?.[2] === 'finish' && method === 'POST') return finish(match[1]!)
    return original(input, init)
  }) as typeof fetch

  if (mode === 'merge') {
    const { projects } = (await (await original('/api/projects')).json()) as { projects: Project[] }
    for (const { id } of projects) await original(`/api/projects/${id}`, { method: 'PATCH', body: JSON.stringify({ finishMode: mode }) })
  }
}

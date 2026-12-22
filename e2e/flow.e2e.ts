import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Browser, Page } from 'playwright-core'
import {
  AGENT_DONE_MARKER,
  AGENT_READY_MARKER,
  RECEIVED_FILE,
  type RunningServer,
  createGitProject,
  createPng,
  findFreePort,
  launchChrome,
  makeTempDir,
  startServer,
  writeDummyChatCli,
} from './support'

const AGENT_PRESET_NAME = 'e2e-flow-agent'
const CHAT_PRESET_NAME = 'e2e-flow-chat'
const PROGRESS_LINE = 'E2E_PROGRESS 設定ファイルを読んでいます'
const REJECT_COMMENT = 'E2E_FLOW_REJECT_ここを直して'
const PR_URL = 'https://github.example.invalid/e2e/e2e-project/pull/1'
const TITLE_DONE = 'E2E 下書き A'
const TITLE_REJECT = 'E2E 下書き B'
const WAIT = { timeout: 30_000 }

let workDir: string
let projectDir: string
let remoteDir: string
let ghLogPath: string
let server: RunningServer | undefined
let browser: Browser | undefined
let agentPath: string
let chatCliPath: string

/**
 * 1 回目: 進捗の一行を出して少し待ち、PNG とコミットを残して終了（→ Review）。
 * 2 回目以降（差し戻し後）: 生きたまま入力を待ち、受け取った行を記録する
 */
function writeFlowAgent(dir: string, pngPath: string): string {
  const scriptPath = path.join(dir, 'flow-agent.sh')
  const script = `#!/bin/sh
marker=".soma/e2e-ran"
mkdir -p .soma/review
if [ ! -f "$marker" ]; then
  : > "$marker"
  echo '${PROGRESS_LINE}'
  sleep 4
  cp '${pngPath}' .soma/review/e2e-shot.png
  echo done > e2e-change.txt
  git add e2e-change.txt
  git -c user.name=e2e -c user.email=e2e@example.invalid commit -q -m 'e2e change'
  echo ${AGENT_DONE_MARKER}
  sleep 2
  exit 0
fi
echo ${AGENT_READY_MARKER}
while IFS= read -r line; do
  printf '%s\\n' "$line" >> '${RECEIVED_FILE}'
  echo "E2E_GOT: $line"
done
`
  fs.writeFileSync(scriptPath, script, { mode: 0o755 })
  return scriptPath
}

/** 本物の gh には絶対に触れないよう、PATH の先頭に置くスタブ。呼ばれた引数は記録する */
function writeGhStub(binDir: string, logPath: string): void {
  fs.mkdirSync(binDir)
  const script = `#!/bin/sh
printf '%s\\n' "$*" >> '${logPath}'
case "$1 $2" in
  "auth status") exit 0 ;;
  "pr create") echo '${PR_URL}'; exit 0 ;;
esac
exit 1
`
  fs.writeFileSync(path.join(binDir, 'gh'), script, { mode: 0o755 })
}

beforeAll(async () => {
  workDir = makeTempDir('soma-kanban-e2e-flow-')
  projectDir = createGitProject(workDir, 'e2e-project')
  remoteDir = path.join(workDir, 'remote.git')
  execFileSync('git', ['init', '--bare', '-b', 'main', remoteDir], { stdio: 'pipe' })
  execFileSync('git', ['remote', 'add', 'origin', remoteDir], { cwd: projectDir, stdio: 'pipe' })

  const pngPath = path.join(workDir, 'shot.png')
  fs.writeFileSync(pngPath, createPng(240, 160))
  agentPath = writeFlowAgent(workDir, pngPath)
  chatCliPath = writeDummyChatCli(workDir).commandPath

  ghLogPath = path.join(workDir, 'gh-invocations.log')
  const ghBinDir = path.join(workDir, 'gh-bin')
  writeGhStub(ghBinDir, ghLogPath)

  server = await startServer({
    home: path.join(workDir, 'home'),
    port: await findFreePort(),
    env: { PATH: `${ghBinDir}${path.delimiter}${process.env.PATH ?? ''}` },
  })
  browser = await launchChrome()
})

afterAll(async () => {
  await browser?.close().catch(() => undefined)
  await server?.stop()
  fs.rmSync(workDir, { recursive: true, force: true })
})

async function registerPreset(target: Page, name: string, command: string): Promise<void> {
  await target.getByRole('button', { name: '＋ プリセットを追加' }).click()
  const form = target.getByRole('form', { name: 'プリセットの追加' })
  await form.getByLabel('名前').fill(name)
  await form.getByLabel('コマンド').fill(command)
  await form.getByRole('button', { name: '保存' }).click()
  await target.getByRole('list', { name: 'プリセット一覧' }).getByText(name, { exact: true }).waitFor(WAIT)
}

const gotoStage = (target: Page, hash: string) => target.evaluate((value) => void (location.hash = value), hash)

async function runTask(target: Page, title: string): Promise<void> {
  await target.getByRole('radio', { name: new RegExp(title) }).check()
  await target.getByRole('button', { name: '実行', exact: true }).click()
  await target.waitForURL(/#\/run\//, WAIT)
}

/** 完了通知（success）をクリックして Review へ。ハッシュ遷移ではなく、通知からの直行を検証する */
async function openReviewFromNotification(target: Page, title: string): Promise<void> {
  await target.getByRole('button', { name: /^通知/ }).click()
  const item = target
    .getByRole('region', { name: '通知の一覧' })
    .locator('li[data-level="success"]')
    .filter({ hasText: title })
    .first()
  await item.getByRole('button').click({ ...WAIT })
  await target.waitForURL(/#\/review\//, WAIT)
}

async function drawAndReject(target: Page, comment: string): Promise<void> {
  await target.getByRole('button', { name: '書き込む', exact: true }).click()
  const canvas = target.getByLabel('書き込み用のキャンバス')
  await canvas.waitFor(WAIT)
  const box = (await canvas.boundingBox())!
  await target.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3)
  await target.mouse.down()
  await target.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.6, { steps: 10 })
  await target.mouse.up()
  await target.waitForFunction(() => !document.querySelector<HTMLButtonElement>('button[aria-label="取り消し"]')?.disabled, undefined, WAIT)
  await target.getByLabel('コメント').fill(comment)
  await target.getByRole('button', { name: '赤ペンを添えて差し戻す' }).click()
}

/** worktree は `<プロジェクトの親>/.soma-worktrees/<プロジェクト名>/<ブランチ>` に作られる */
function findReceived(): string {
  const worktreesDir = path.join(workDir, '.soma-worktrees', 'e2e-project')
  if (!fs.existsSync(worktreesDir)) return ''
  return fs
    .readdirSync(worktreesDir)
    .map((entry) => path.join(worktreesDir, entry, RECEIVED_FILE))
    .filter((file) => fs.existsSync(file))
    .map((file) => fs.readFileSync(file, 'utf8'))
    .join('\n')
}

test('Compose → Run → 通知 → Review → Done（PR）と、Review からの差し戻し', async () => {
  const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  try {
    await page.goto(server!.openUrl)
    await page.getByRole('region', { name: 'ボード' }).waitFor(WAIT)

    // 準備: プロジェクト登録と、チャット用・実行用のダミープリセット
    await page.getByRole('button', { name: '⚙ 設定' }).click()
    const settings = page.getByRole('dialog')
    await settings.getByLabel('プロジェクトのパス').fill(projectDir)
    await settings.getByRole('button', { name: '手動で追加' }).click()
    await settings.getByRole('list', { name: '登録済みプロジェクト' }).getByText('e2e-project', { exact: true }).waitFor(WAIT)
    await registerPreset(page, CHAT_PRESET_NAME, chatCliPath)
    await registerPreset(page, AGENT_PRESET_NAME, agentPath)
    // 「実行」は既定プリセットで起動する。先頭は実物の claude なので、ダミーを既定にして実 CLI を呼ばない
    await page.getByRole('button', { name: `自動起動に設定: ${AGENT_PRESET_NAME}` }).click()
    await page.getByRole('button', { name: '設定を閉じる' }).click()

    // 1. Compose: 要望を送り、返ってきた下書き 2 件をどちらも作る
    await gotoStage(page, '#/compose')
    const compose = page.getByTestId('compose-screen')
    await compose.waitFor(WAIT)
    // 組み込みの既定プリセット（実物の claude）が先頭にあるので、必ずダミーを明示して選ぶ。実 CLI を呼ばないため
    await compose.getByLabel('使う AI').selectOption({ label: CHAT_PRESET_NAME })
    await compose.getByLabel('AI へのメッセージ').fill('E2E_REQUEST_ログイン画面を作りたい')
    await compose.getByRole('button', { name: '送信', exact: true }).click()
    const drafts = compose.getByRole('list', { name: 'タスクの下書き' }).getByRole('listitem')
    await expect.poll(() => drafts.count(), WAIT).toBe(2)
    await compose.getByRole('button', { name: '選んだ 2 件を作成' }).click()
    await compose.getByRole('radio', { name: new RegExp(TITLE_DONE) }).waitFor(WAIT)
    await compose.getByRole('radio', { name: new RegExp(TITLE_REJECT) }).waitFor(WAIT)

    // 2. Run: 実行 → ダミー CLI が動き、進捗の一行が出る
    await runTask(page, TITLE_DONE)
    await expect.poll(() => page.getByTestId('run-line').innerText(), WAIT).toContain(PROGRESS_LINE)

    // 3. 完了通知 → Review。撮影された画像が出る
    await openReviewFromNotification(page, TITLE_DONE)
    await page.getByRole('region', { name: 'レビュー' }).getByRole('img').first().waitFor(WAIT)

    // 4. OK → Done: プレビューを見せて、確定するまで push しない
    expect(fs.existsSync(ghLogPath) && fs.readFileSync(ghLogPath, 'utf8').includes('pr create')).toBe(false)
    await page.getByTestId('review-approve').click()
    await page.waitForURL(/#\/done\//, WAIT)
    const preview = page.getByTestId('done-preview')
    await preview.waitFor(WAIT)
    expect(await preview.innerText()).toMatch(/task\//)
    expect(await page.getByTestId('done-diffstat').innerText()).toContain('e2e-change.txt')
    expect(execFileSync('git', ['branch', '--list', 'task/*'], { cwd: remoteDir }).toString()).toBe('')

    await page.getByTestId('done-confirm').click()
    const link = page.getByTestId('done-pr-link')
    await link.waitFor(WAIT)
    expect(await link.getAttribute('href')).toBe(PR_URL)
    // 作業ブランチだけが bare remote に届き、gh は PR 作成（と認証確認）しか呼ばれていない
    const pushed = execFileSync('git', ['branch', '--list', 'task/*'], { cwd: remoteDir }).toString()
    expect(pushed).toMatch(/task\//)
    expect(execFileSync('git', ['branch', '--list', 'main'], { cwd: remoteDir }).toString()).toBe('')
    const ghCalls = fs.readFileSync(ghLogPath, 'utf8').split('\n').filter((line) => line !== '')
    expect(ghCalls.every((line) => line.startsWith('auth status') || line.startsWith('pr create'))).toBe(true)
    expect(ghCalls.some((line) => line.startsWith('pr create') && line.includes('--head task/'))).toBe(true)

    // 5. 差し戻しの分岐: 別のタスクを Review で差し戻すと Run に戻り、指示がセッションへ届く
    await page.getByTestId('step-compose').click()
    await runTask(page, TITLE_REJECT)
    await openReviewFromNotification(page, TITLE_REJECT)
    await page.getByRole('region', { name: 'レビュー' }).getByRole('button', { name: '書き込む', exact: true }).waitFor(WAIT)
    await drawAndReject(page, REJECT_COMMENT)
    await page.waitForURL(/#\/run\//, WAIT)
    await expect.poll(findReceived, WAIT).toContain(REJECT_COMMENT)
  } catch (error) {
    const kept = path.join(makeTempDir('soma-kanban-e2e-failure-'), 'failure.png')
    await page.screenshot({ path: kept }).catch(() => undefined)
    console.error(`E2E failed. screenshot: ${kept}`)
    throw error
  } finally {
    await context.close()
  }
})

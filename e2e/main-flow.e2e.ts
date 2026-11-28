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
  writeDummyAgent,
} from './support'

const COMMENT = 'E2E_COMMENT_ここを直して'
const PRESET_NAME = 'e2e-dummy-agent'
const TASK_TITLE = 'e2e task'
const RESTART_TASK_TITLE = 'e2e task restart'
const RESTART_COMMENT = 'E2E_RESTART_COMMENT_終了後の差し戻し'
const WAIT = { timeout: 30_000 }

let workDir: string
let projectDir: string
let server: RunningServer | undefined
let browser: Browser | undefined
let page: Page | undefined

beforeAll(async () => {
  workDir = makeTempDir('soma-kanban-e2e-')
  projectDir = createGitProject(workDir, 'e2e-project')
  const pngPath = path.join(workDir, 'shot.png')
  fs.writeFileSync(pngPath, createPng(240, 160))
  const agentPath = writeDummyAgent(workDir, pngPath)
  fs.writeFileSync(path.join(workDir, 'agent-path.txt'), agentPath)
  server = await startServer({ home: path.join(workDir, 'home'), port: await findFreePort() })
  browser = await launchChrome()
})

afterAll(async () => {
  await browser?.close().catch(() => undefined)
  await server?.stop()
  fs.rmSync(workDir, { recursive: true, force: true })
})

const column = (target: Page, id: string) => target.locator(`section[data-column="${id}"]`)
/**
 * Review 列は In Progress 列に統合され、レビュー待ちは未読マーク（data-unread）で表される。
 * 'review' は「In Progress 列の未読カード」、'in_progress' は「既読カード」として扱い、元の流れの意味を保つ
 */
const card = (target: Page, columnId: string, title = TASK_TITLE) => {
  if (columnId !== 'review' && columnId !== 'in_progress') return column(target, columnId).getByRole('article', { name: title })
  const isUnread = columnId === 'review'
  return column(target, 'in_progress').locator(`article[data-unread="${isUnread}"]`).and(target.getByRole('article', { name: title }))
}

async function registerPreset(target: Page, command: string): Promise<void> {
  await target.getByRole('button', { name: '＋ プリセットを追加' }).click()
  const form = target.getByRole('form', { name: 'プリセットの追加' })
  await form.getByLabel('名前').fill(PRESET_NAME)
  await form.getByLabel('コマンド').fill(command)
  await form.getByRole('button', { name: '保存' }).click()
  await target.getByRole('list', { name: 'プリセット一覧' }).getByText(PRESET_NAME).waitFor(WAIT)
}

async function startSession(target: Page): Promise<void> {
  await target.getByRole('button', { name: '＋ 新しいセッション' }).click()
  await target.getByLabel('プリセット').selectOption({ label: PRESET_NAME })
  await target.getByRole('button', { name: '起動', exact: true }).click()
}

/** ギャラリーで画像を選んである状態から、1 本線を書いてコメントを添え、差し戻しを押す */
async function drawAndSend(target: Page, comment: string): Promise<void> {
  await target.getByRole('button', { name: '書き込む', exact: true }).click()
  const canvas = target.getByLabel('書き込み用のキャンバス')
  await canvas.waitFor(WAIT)
  const box = (await canvas.boundingBox())!
  await target.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3)
  await target.mouse.down()
  await target.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.6, { steps: 10 })
  await target.mouse.up()
  // 書き込みが履歴に入ったこと（取り消しが押せる）
  await target.getByRole('button', { name: '取り消し' }).waitFor({ state: 'visible', ...WAIT })
  await target.waitForFunction(() => !document.querySelector<HTMLButtonElement>('button[aria-label="取り消し"]')?.disabled, undefined, WAIT)
  await target.getByLabel('コメント').fill(comment)
  await target.getByRole('button', { name: '赤ペンを添えて差し戻す' }).click()
}

async function terminalText(target: Page): Promise<string> {
  return (await target.getByTestId('terminal-pane').locator('.xterm-rows:visible').allInnerTexts()).join('\n')
}

test('起動コードから差し戻しまでの主要な流れ', async () => {
  const context = await browser!.newContext({ viewport: { width: 1280, height: 800 } })
  page = await context.newPage()
  try {
    // 起動コード交換 → ボード
    await page.goto(server!.openUrl)
    await page.getByRole('region', { name: 'ボード' }).waitFor(WAIT)
    expect(page.url()).not.toContain('code=')

    // プロジェクト登録（手動追加）とダミーのプリセット
    await page.getByRole('button', { name: '⚙ 設定' }).click()
    const settings = page.getByRole('dialog')
    await settings.getByLabel('プロジェクトのパス').fill(projectDir)
    await settings.getByRole('button', { name: '手動で追加' }).click()
    await settings.getByRole('list', { name: '登録済みプロジェクト' }).getByText('e2e-project', { exact: true }).waitFor(WAIT)
    await registerPreset(page, fs.readFileSync(path.join(workDir, 'agent-path.txt'), 'utf8'))
    await page.getByRole('button', { name: '設定を閉じる' }).click()

    // タスク作成（worktree あり）
    await page.getByRole('button', { name: '＋ 新規タスク' }).click()
    const dialog = page.getByRole('dialog', { name: '新規タスク' })
    await dialog.getByLabel('タイトル').fill(TASK_TITLE)
    await dialog.getByLabel('worktree を作る').check()
    await dialog.getByRole('button', { name: '作成', exact: true }).click()
    await card(page, 'todo').waitFor(WAIT)
    await card(page, 'todo').getByText('⎇').waitFor(WAIT)

    // セッション起動 → 目印の文字列 → 終了で Review へ
    await card(page, 'todo').getByRole('button', { name: `ターミナルを開く: ${TASK_TITLE}` }).click()
    await startSession(page)
    await expect.poll(() => terminalText(page!), WAIT).toContain(AGENT_DONE_MARKER)
    await card(page, 'in_progress').waitFor(WAIT)
    await card(page, 'review').waitFor(WAIT)

    // .soma/review の PNG がギャラリーに出る
    await card(page, 'review').getByRole('button', { name: `レビューを開く: ${TASK_TITLE}` }).click()
    const gallery = page.getByRole('complementary', { name: 'ギャラリー' })
    await gallery.getByRole('button', { name: /画像・エージェント/ }).waitFor(WAIT)

    // 差し戻しはセッションが動いていないと送れないので、2 つ目（生きたまま入力を待つ）を起動する。
    // 起動でカードは In Progress へ自動で動く
    await card(page, 'review').getByRole('button', { name: `ターミナルを開く: ${TASK_TITLE}` }).click()
    await startSession(page)
    await expect.poll(() => terminalText(page!), WAIT).toContain(AGENT_READY_MARKER)
    await card(page, 'in_progress').waitFor(WAIT)

    await card(page, 'in_progress').getByRole('button', { name: `レビューを開く: ${TASK_TITLE}` }).click()
    await gallery.getByRole('button', { name: /画像・エージェント/ }).click()
    await drawAndSend(page, COMMENT)

    // 差し戻し → In Progress に戻り、PTY に指示が届く
    await page.getByRole('status').filter({ hasText: '送りました' }).waitFor(WAIT)
    await expect.poll(findReceived, WAIT).toContain(COMMENT)
    await page.getByRole('button', { name: '閉じる', exact: true }).click()
    await card(page, 'in_progress').waitFor(WAIT)
    await card(page, 'in_progress').getByRole('button', { name: `ターミナルを開く: ${TASK_TITLE}` }).click()
    // 開き直すと先頭（終了済み）のタブが選ばれるので、動いている方へ切り替える
    await page.getByRole('tab', { name: /実行中/ }).click()
    await expect.poll(() => terminalText(page!), WAIT).toContain('E2E_GOT')

    // 続けて、セッションが終了して Review に来たカードへの差し戻し（動いているセッションが無い）。
    // 同じプリセットで新しいセッションが起動し、指示が届いて In Progress に戻る
    await page.getByRole('button', { name: '＋ 新規タスク' }).click()
    const restartDialog = page.getByRole('dialog', { name: '新規タスク' })
    await restartDialog.getByLabel('タイトル').fill(RESTART_TASK_TITLE)
    await restartDialog.getByLabel('worktree を作る').check()
    await restartDialog.getByRole('button', { name: '作成', exact: true }).click()
    await card(page, 'todo', RESTART_TASK_TITLE).getByText('⎇').waitFor(WAIT)
    await card(page, 'todo', RESTART_TASK_TITLE).getByRole('button', { name: `ターミナルを開く: ${RESTART_TASK_TITLE}` }).click()
    await startSession(page)
    await card(page, 'review', RESTART_TASK_TITLE).waitFor(WAIT)
    await card(page, 'review', RESTART_TASK_TITLE).getByRole('button', { name: `レビューを開く: ${RESTART_TASK_TITLE}` }).click()
    await gallery.getByRole('button', { name: /画像・エージェント/ }).click()
    await drawAndSend(page, RESTART_COMMENT)
    await page.getByRole('status').filter({ hasText: '送りました' }).waitFor(WAIT)
    await expect.poll(findReceived, WAIT).toContain(RESTART_COMMENT)
    await page.getByRole('button', { name: '閉じる', exact: true }).click()
    await card(page, 'in_progress', RESTART_TASK_TITLE).waitFor(WAIT)
    await card(page, 'in_progress', RESTART_TASK_TITLE).getByRole('button', { name: `ターミナルを開く: ${RESTART_TASK_TITLE}` }).click()
    await page.getByRole('tab', { name: /実行中/ }).click()
    await expect.poll(() => terminalText(page!), WAIT).toContain('E2E_GOT')
  } catch (error) {
    const shot = path.join(workDir, 'failure.png')
    await page.screenshot({ path: shot }).catch(() => undefined)
    // workDir は afterAll で消えるので、失敗用のコピーを別に残す
    const kept = path.join(makeTempDir('soma-kanban-e2e-failure-'), 'failure.png')
    if (fs.existsSync(shot)) fs.copyFileSync(shot, kept)
    console.error(`E2E failed. screenshot: ${kept}`)
    throw error
  } finally {
    await context.close()
  }
})

/** worktree は `<プロジェクトの親>/.soma-worktrees/<プロジェクト名>/<ブランチ>` に作られる */
function findReceived(): string {
  const worktreesDir = path.join(workDir, '.soma-worktrees', 'e2e-project')
  if (!fs.existsSync(worktreesDir)) return ''
  return fs.readdirSync(worktreesDir)
    .map((entry) => path.join(worktreesDir, entry, RECEIVED_FILE))
    .filter((file) => fs.existsSync(file))
    .map((file) => fs.readFileSync(file, 'utf8'))
    .join('\n')
}

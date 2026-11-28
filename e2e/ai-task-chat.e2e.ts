import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Browser, Page } from 'playwright-core'
import {
  type RunningServer,
  createGitProject,
  findFreePort,
  launchChrome,
  makeTempDir,
  readChatInvocations,
  startServer,
  writeDummyChatCli,
} from './support'

const PRESET_NAME = 'e2e-chat-claude'
const REQUEST_TEXT = 'E2E_REQUEST_ログイン画面を作りたい'
const WAIT = { timeout: 30_000 }
// task-chat.svelte.ts の MESSAGE_CHAT_FAILED と同じ固定文言。CLI の stderr やパスが漏れないことも確かめる
const CHAT_FAILED_MESSAGE = 'AI から返事をもらえませんでした。もう一度送るか、手入力で作成してください。'

let workDir: string
let projectDir: string
let chatCli: ReturnType<typeof writeDummyChatCli>
let server: RunningServer | undefined
let browser: Browser | undefined

beforeAll(async () => {
  workDir = makeTempDir('soma-kanban-e2e-chat-')
  projectDir = createGitProject(workDir, 'e2e-chat-project')
  chatCli = writeDummyChatCli(workDir)
  server = await startServer({ home: path.join(workDir, 'home'), port: await findFreePort() })
  browser = await launchChrome()
})

afterAll(async () => {
  await browser?.close().catch(() => undefined)
  await server?.stop()
  fs.rmSync(workDir, { recursive: true, force: true })
})

const column = (target: Page, id: string) => target.locator(`section[data-column="${id}"]`)

async function openChat(target: Page) {
  await target.getByRole('button', { name: '＋ 新規タスク' }).click()
  const dialog = target.getByRole('dialog', { name: '新規タスク' })
  await dialog.getByText('AIと相談', { exact: true }).click()
  const chat = dialog.getByRole('region', { name: 'AIと相談' })
  // 組み込みの既定プリセット（実物の claude）が先頭にあるので、必ずダミーを明示して選ぶ。実 CLI を呼ばないため
  await chat.getByLabel('使う AI').selectOption({ label: PRESET_NAME })
  return { dialog, chat }
}

async function sendMessage(chat: ReturnType<Page['getByRole']>, text: string): Promise<void> {
  await chat.getByLabel('AI へのメッセージ').fill(text)
  await chat.getByRole('button', { name: '送信', exact: true }).click()
}

test('チャットで下書きを作り、選んだ 1 件だけがボードに載る。失敗しても手入力で作れる', async () => {
  const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  try {
    await page.goto(server!.openUrl)
    await page.getByRole('region', { name: 'ボード' }).waitFor(WAIT)

    await page.getByRole('button', { name: '⚙ 設定' }).click()
    const settings = page.getByRole('dialog')
    await settings.getByLabel('プロジェクトのパス').fill(projectDir)
    await settings.getByRole('button', { name: '手動で追加' }).click()
    await settings.getByRole('list', { name: '登録済みプロジェクト' }).getByText('e2e-chat-project', { exact: true }).waitFor(WAIT)
    await page.getByRole('button', { name: '＋ プリセットを追加' }).click()
    const form = page.getByRole('form', { name: 'プリセットの追加' })
    await form.getByLabel('名前').fill(PRESET_NAME)
    await form.getByLabel('コマンド').fill(chatCli.commandPath)
    await form.getByRole('button', { name: '保存' }).click()
    await page.getByRole('list', { name: 'プリセット一覧' }).getByText(PRESET_NAME).waitFor(WAIT)
    await page.getByRole('button', { name: '設定を閉じる' }).click()

    // 相談 → 返答と下書き 2 件 → 1 件だけ選んで作成
    const first = await openChat(page)
    await sendMessage(first.chat, REQUEST_TEXT)
    await first.chat.getByRole('log', { name: '会話' }).getByText('二つに分けて提案します。').waitFor(WAIT)
    const drafts = first.chat.getByRole('list', { name: 'タスクの下書き' }).getByRole('listitem')
    await expect.poll(() => drafts.count(), WAIT).toBe(2)
    await drafts.nth(1).getByRole('checkbox').uncheck()
    await first.chat.getByRole('button', { name: '選んだ 1 件を作成' }).click()
    await first.dialog.waitFor({ state: 'hidden', ...WAIT })

    const todo = column(page, 'todo')
    await todo.getByRole('article', { name: 'E2E 下書き A' }).waitFor(WAIT)
    expect(await page.getByRole('article').count()).toBe(1)
    expect(await page.getByRole('article', { name: 'E2E 下書き B' }).count()).toBe(0)

    // ダミー CLI に渡った引数: 読み取り専用の指定があり、プロンプトは argv ではなく stdin
    const [invocation] = readChatInvocations(chatCli.logPath)
    expect(invocation).toBeDefined()
    expect(invocation!.argv).toContain('--restricted')
    expect(invocation!.argv).toContain('-p')
    expect(invocation!.argv.join('\n')).not.toContain(REQUEST_TEXT)
    expect(invocation!.stdin).toContain(REQUEST_TEXT)

    // CLI が非ゼロ終了 → 固定文言のエラー。CLI の出力は画面に出ない。手入力では作れる
    fs.writeFileSync(chatCli.failFilePath, '')
    const second = await openChat(page)
    await sendMessage(second.chat, '失敗するはずの相談')
    const alert = second.chat.getByRole('alert')
    await alert.waitFor(WAIT)
    expect(await alert.innerText()).toBe(CHAT_FAILED_MESSAGE)
    expect(await second.dialog.innerText()).not.toContain('E2E_SECRET_STDERR')
    await second.dialog.locator('form').getByLabel('タイトル').fill('E2E 手入力タスク')
    await second.dialog.getByRole('button', { name: '作成', exact: true }).click()
    await todo.getByRole('article', { name: 'E2E 手入力タスク' }).waitFor(WAIT)
    expect(await page.getByRole('article').count()).toBe(2)
  } catch (error) {
    const kept = path.join(makeTempDir('soma-kanban-e2e-failure-'), 'failure.png')
    await page.screenshot({ path: kept }).catch(() => undefined)
    console.error(`E2E failed. screenshot: ${kept}`)
    throw error
  } finally {
    await context.close()
  }
})

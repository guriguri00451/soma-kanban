import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Browser } from 'playwright-core'
import { type RunningServer, createGitProject, createPng, findFreePort, launchChrome, makeTempDir, startServer } from './support'

const TASK_TITLE = 'e2e attachment task'
const WAIT = { timeout: 30_000 }

let workDir: string
let projectDir: string
let server: RunningServer | undefined
let browser: Browser | undefined

beforeAll(async () => {
  workDir = makeTempDir('soma-kanban-e2e-attach-')
  projectDir = createGitProject(workDir, 'e2e-attach-project')
  fs.writeFileSync(path.join(workDir, 'shot.png'), createPng(240, 160))
  server = await startServer({ home: path.join(workDir, 'home'), port: await findFreePort() })
  browser = await launchChrome()
})

afterAll(async () => {
  await browser?.close().catch(() => undefined)
  await server?.stop()
  fs.rmSync(workDir, { recursive: true, force: true })
})

test('添付した画像を赤ペンで編集すると、元画像を残したまま別の添付として増え、削除できる', async () => {
  const context = await browser!.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  try {
    await page.goto(server!.openUrl)
    await page.getByRole('region', { name: 'ボード' }).waitFor(WAIT)
    await page.getByRole('button', { name: '⚙ 設定' }).click()
    const settings = page.getByRole('dialog')
    await settings.getByLabel('プロジェクトのパス').fill(projectDir)
    await settings.getByRole('button', { name: '手動で追加' }).click()
    await settings.getByRole('list', { name: '登録済みプロジェクト' }).getByText('e2e-attach-project', { exact: true }).waitFor(WAIT)
    await page.getByRole('button', { name: '設定を閉じる' }).click()

    await page.getByRole('button', { name: '＋ 新規タスク' }).click()
    const created = page.getByRole('dialog', { name: '新規タスク' })
    await created.getByLabel('タイトル').fill(TASK_TITLE)
    await created.getByRole('button', { name: '作成', exact: true }).click()
    await page.getByRole('article', { name: TASK_TITLE }).waitFor(WAIT)

    await page.getByRole('button', { name: `タスクを編集: ${TASK_TITLE}` }).click()
    const dialog = page.getByRole('dialog', { name: 'タスクを編集' })
    await dialog.getByTestId('attachment-input').setInputFiles(path.join(workDir, 'shot.png'))
    const items = dialog.getByTestId('attachment-item')
    await expect.poll(() => items.count(), WAIT).toBe(1)
    await dialog.locator('[data-kind="saved"]').waitFor(WAIT)

    // 拡大 → 赤ペンで編集
    await items.first().getByRole('button', { name: /^拡大:/ }).click()
    await page.getByRole('button', { name: '赤ペンで編集' }).click()
    const canvas = page.getByLabel('書き込み用のキャンバス')
    await canvas.waitFor(WAIT)

    // 375px でも枠に収まり、保存ボタンに届く
    await page.setViewportSize({ width: 375, height: 700 })
    await expect.poll(async () => (await canvas.boundingBox())?.width ?? 9999, WAIT).toBeLessThanOrEqual(375)
    await page.getByRole('button', { name: '編集後の画像を追加' }).waitFor({ state: 'visible', ...WAIT })
    await page.setViewportSize({ width: 1280, height: 800 })

    const box = (await canvas.boundingBox())!
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.6, { steps: 10 })
    await page.mouse.up()
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('button[aria-label="取り消し"]')?.disabled, undefined, WAIT)
    await page.getByRole('button', { name: '編集後の画像を追加' }).click()

    // 元画像は残り、編集後が別の添付として増える
    await canvas.waitFor({ state: 'hidden', ...WAIT })
    await expect.poll(() => items.count(), WAIT).toBe(2)
    await dialog.getByRole('button', { name: '削除: shot-edited.png' }).waitFor(WAIT)
    await dialog.getByRole('button', { name: '削除: shot.png' }).waitFor(WAIT)

    // 削除（編集後 → 元画像）
    await dialog.getByRole('button', { name: '削除: shot-edited.png' }).click()
    await expect.poll(() => items.count(), WAIT).toBe(1)
    await dialog.getByRole('button', { name: '削除: shot.png' }).click()
    await expect.poll(() => items.count(), WAIT).toBe(0)
  } catch (error) {
    const kept = path.join(makeTempDir('soma-kanban-e2e-failure-'), 'failure.png')
    await page.screenshot({ path: kept }).catch(() => undefined)
    console.error(`E2E failed. screenshot: ${kept}`)
    throw error
  } finally {
    await context.close()
  }
})

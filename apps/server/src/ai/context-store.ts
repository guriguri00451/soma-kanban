import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AiProjectContext } from '@soma-kanban/shared'

export const MAX_OVERVIEW_LENGTH = 20_000

/** projectId / roleId 共通。パス要素にそのまま使うので英数字とハイフンだけ許す */
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/

export class InvalidIdError extends Error {
  constructor() {
    super('ID の形式が正しくありません')
    this.name = 'InvalidIdError'
  }
}

export function isValidId(id: unknown): id is string {
  return typeof id === 'string' && ID_PATTERN.test(id)
}

export function assertValidId(id: unknown): asserts id is string {
  if (!isValidId(id)) throw new InvalidIdError()
}

/** 書き込み途中のファイルを読まれないよう、同じディレクトリの一時ファイルから rename する */
export async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(tmpPath, content, 'utf8')
    await fs.rename(tmpPath, filePath)
  } catch (error) {
    await fs.rm(tmpPath, { force: true })
    throw error
  }
}

interface OverviewMeta {
  generatedAt?: string
  headSha?: string
  edited: boolean
}

export interface ContextStore {
  readonly home: string
  /** status は generating を重ねた値 */
  get(projectId: string): Promise<AiProjectContext>
  /** 生成中かどうかを重ねない（missing / ready のみ）。再生成の判定用 */
  read(projectId: string): Promise<AiProjectContext>
  saveGenerated(projectId: string, overview: string, headSha: string | undefined): Promise<AiProjectContext>
  /** 手編集の保存。生成時刻・HEAD は残し、edited: true にする */
  saveEdited(projectId: string, overview: string): Promise<AiProjectContext>
  /** 同一プロジェクトの生成を排他する。取れたら true */
  tryBeginGeneration(projectId: string): boolean
  endGeneration(projectId: string): void
}

function isNotFound(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
}

async function readOptional(filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, 'utf8')
  } catch (error) {
    if (isNotFound(error)) return undefined
    throw error
  }
}

function parseMeta(raw: string | undefined): OverviewMeta {
  if (raw === undefined) return { edited: false }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return { edited: false }
    const record = parsed as Record<string, unknown>
    return {
      edited: record.edited === true,
      ...(typeof record.generatedAt === 'string' ? { generatedAt: record.generatedAt } : {}),
      ...(typeof record.headSha === 'string' ? { headSha: record.headSha } : {}),
    }
  } catch {
    // meta が壊れていても overview 自体は使えるべきなので、メタ無し（再生成の対象）として扱う
    return { edited: false }
  }
}

export function createContextStore(home: string): ContextStore {
  const generating = new Set<string>()
  const projectDir = (projectId: string) => {
    assertValidId(projectId)
    return path.join(home, 'ai', 'projects', projectId)
  }

  async function writeBoth(projectId: string, overview: string, meta: OverviewMeta): Promise<void> {
    const dir = projectDir(projectId)
    // 先に本文を書く。meta だけ新しい状態（本文なし）を作らないため
    await writeFileAtomic(path.join(dir, 'overview.md'), overview)
    await writeFileAtomic(path.join(dir, 'meta.json'), JSON.stringify(meta))
  }

  const store: ContextStore = {
    home,
    async read(projectId) {
      const dir = projectDir(projectId)
      const overview = await readOptional(path.join(dir, 'overview.md'))
      if (overview === undefined) return { overview: '', edited: false, status: 'missing' }
      const meta = parseMeta(await readOptional(path.join(dir, 'meta.json')))
      return { overview, ...meta, status: 'ready' }
    },
    async get(projectId) {
      const context = await store.read(projectId)
      return generating.has(projectId) ? { ...context, status: 'generating' } : context
    },
    async saveGenerated(projectId, overview, headSha) {
      await writeBoth(projectId, overview, {
        edited: false,
        generatedAt: new Date().toISOString(),
        ...(headSha ? { headSha } : {}),
      })
      return store.read(projectId)
    },
    async saveEdited(projectId, overview) {
      const previous = parseMeta(await readOptional(path.join(projectDir(projectId), 'meta.json')))
      await writeBoth(projectId, overview, { ...previous, edited: true })
      return store.get(projectId)
    },
    tryBeginGeneration(projectId) {
      assertValidId(projectId)
      if (generating.has(projectId)) return false
      generating.add(projectId)
      return true
    },
    endGeneration(projectId) {
      generating.delete(projectId)
    },
  }
  return store
}

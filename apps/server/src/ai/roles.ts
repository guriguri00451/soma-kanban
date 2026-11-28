import fs from 'node:fs/promises'
import path from 'node:path'
import type { AiRole } from '@soma-kanban/shared'
import { assertValidId, isValidId, writeFileAtomic } from './context-store.js'

export const MAX_ROLES = 20
export const MAX_ROLE_NAME_LENGTH = 50
export const MAX_ROLE_CONTENT_LENGTH = 5_000

const SEEDED_MARKER = '.seeded'

export class InvalidRolesError extends Error {
  constructor() {
    super('ロールの内容が正しくありません')
    this.name = 'InvalidRolesError'
  }
}

export const SEED_ROLES: readonly AiRole[] = [
  {
    id: 'engineer',
    name: 'エンジニア',
    content: [
      '実装・修正・調査の依頼として書く。',
      '- 目的と、変えたい振る舞い（現状と期待）を明記する',
      '- 対象のファイルやモジュールが分かれば挙げる',
      '- 完了条件（テスト・型チェックなど確認方法）を書く',
      '- 大きい要望は、親 1 つ + 互いに独立した子に分ける（同じファイルの変更・前提になる成果物・ポートの取り合いがある組は 1 つにまとめる）。順序つきのタスクは並べない',
    ].join('\n'),
  },
  {
    id: 'designer',
    name: 'デザイナー',
    content: [
      'UI・見た目・体験の依頼として書く。',
      '- 対象の画面と、直したい点・狙う体験を明記する',
      '- 既存のデザイン（トークン・コンポーネント）に揃える前提を書く',
      '- 確認する画面幅（例: 375px と 1280px）と状態（空・エラー・読み込み中）を挙げる',
      '- 見た目の最終判断は人が行うので、確認してほしい観点を書く',
    ].join('\n'),
  },
]

// ファイル形式: 1 行目 `name: <名前>`、空行、本文。名前は 1 行に限る
function serializeRole(role: AiRole): string {
  return `name: ${role.name}\n\n${role.content}`
}

function parseRole(id: string, raw: string): AiRole | undefined {
  const match = /^name: ([^\n]*)\n\n?([\s\S]*)$/.exec(raw)
  if (!match) return undefined
  return { id, name: match[1]!, content: match[2]! }
}

function validateRoles(roles: unknown): AiRole[] {
  if (!Array.isArray(roles) || roles.length > MAX_ROLES) throw new InvalidRolesError()
  const seenIds = new Set<string>()
  return roles.map((value: unknown) => {
    const role = value as Partial<AiRole> | null
    if (
      typeof role !== 'object' || role === null ||
      !isValidId(role.id) || seenIds.has(role.id) ||
      typeof role.name !== 'string' || role.name.trim() === '' ||
      role.name.length > MAX_ROLE_NAME_LENGTH || /[\r\n]/.test(role.name) ||
      typeof role.content !== 'string' || role.content.length > MAX_ROLE_CONTENT_LENGTH
    ) {
      throw new InvalidRolesError()
    }
    seenIds.add(role.id)
    return { id: role.id, name: role.name.trim(), content: role.content }
  })
}

export interface RoleStore {
  list(): Promise<AiRole[]>
  /** 全件置き換え。送られなかった既存ロールは削除する */
  replaceAll(roles: unknown): Promise<AiRole[]>
}

export function createRoleStore(home: string): RoleStore {
  const dir = path.join(home, 'ai', 'roles')
  const roleFile = (id: string) => {
    assertValidId(id)
    return path.join(dir, `${id}.md`)
  }
  const markerPath = path.join(dir, SEEDED_MARKER)

  async function exists(filePath: string): Promise<boolean> {
    return fs.stat(filePath).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false
      throw error
    })
  }

  // マーカーはユーザーが全ロールを消した後に復活させないための記録
  async function seedOnce(): Promise<void> {
    if (await exists(markerPath)) return
    for (const role of SEED_ROLES) {
      if (!(await exists(roleFile(role.id)))) await writeFileAtomic(roleFile(role.id), serializeRole(role))
    }
    await writeFileAtomic(markerPath, new Date().toISOString())
  }

  async function readAll(): Promise<AiRole[]> {
    let entries: string[]
    try {
      entries = await fs.readdir(dir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const roles: AiRole[] = []
    for (const entry of entries.sort()) {
      if (!entry.endsWith('.md')) continue
      const id = entry.slice(0, -3)
      if (!isValidId(id)) continue
      const role = parseRole(id, await fs.readFile(path.join(dir, entry), 'utf8'))
      if (role) roles.push(role)
    }
    return roles
  }

  return {
    async list() {
      await seedOnce()
      return readAll()
    },
    async replaceAll(input) {
      const roles = validateRoles(input)
      await seedOnce()
      const keepIds = new Set(roles.map((role) => role.id))
      for (const existing of await readAll()) {
        if (!keepIds.has(existing.id)) await fs.rm(roleFile(existing.id), { force: true })
      }
      for (const role of roles) await writeFileAtomic(roleFile(role.id), serializeRole(role))
      return readAll()
    },
  }
}

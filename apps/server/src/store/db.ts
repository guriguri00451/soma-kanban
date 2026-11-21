import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { migrations, type Migration } from './migrations.js'

// vitest(vite-node) が `node:sqlite` を組み込みとして解決できないことがあるため、require 経由で読む
const { DatabaseSync: DatabaseSyncCtor } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')

export type Db = DatabaseSync

export function openDatabase(home: string, list: Migration[] = migrations): Db {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  const db = new DatabaseSyncCtor(path.join(home, 'kanban.db'))
  try {
    db.exec('PRAGMA foreign_keys = ON')
    db.exec('PRAGMA journal_mode = WAL')
    migrate(db, list)
  } catch (error) {
    db.close()
    throw error
  }
  return db
}

export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function migrate(db: Db, list: Migration[]): void {
  const current = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)
  const latest = list.reduce((max, m) => Math.max(max, m.version), 0)
  if (current > latest) {
    // 古いコードで新しい DB を触ると壊しかねないので、書き込む前に止める
    throw new Error(
      `Database schema version ${current} is newer than this app supports (${latest}). Update soma-kanban before opening this database.`,
    )
  }
  for (const migration of [...list].sort((a, b) => a.version - b.version)) {
    if (migration.version <= current) continue
    transaction(db, () => {
      db.exec(migration.sql)
      // PRAGMA はプレースホルダを使えない。version は定数の number なので埋め込みで安全
      db.exec(`PRAGMA user_version = ${Math.trunc(migration.version)}`)
    })
  }
}

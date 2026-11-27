import fs from 'node:fs/promises'
import path from 'node:path'
import type { Project, ScanRoot } from '@soma-kanban/shared'
import type { Store } from '../store/index.js'
import { runGit } from './exec.js'

export interface DiscoveredRepo { name: string; path: string }

const IGNORED_DIRS = new Set(['node_modules'])

async function isDirectory(p: string): Promise<boolean> {
  try { return (await fs.stat(p)).isDirectory() } catch { return false }
}

async function exists(p: string): Promise<boolean> {
  try { await fs.stat(p); return true } catch { return false }
}

export async function scanRoot(rootPath: string): Promise<DiscoveredRepo[]> {
  if (!(await exists(rootPath))) throw new Error(`スキャンルートが存在しません: ${rootPath}`)
  if (!(await isDirectory(rootPath))) throw new Error(`スキャンルートがディレクトリではありません: ${rootPath}`)

  const entries = await fs.readdir(rootPath)
  const found: DiscoveredRepo[] = []
  for (const name of entries.sort()) {
    if (name.startsWith('.') || IGNORED_DIRS.has(name)) continue
    const dir = path.join(rootPath, name)
    // `.git` が worktree 形式ではファイルになるので、種別を問わず存在だけ見る
    if ((await isDirectory(dir)) && (await exists(path.join(dir, '.git')))) found.push({ name, path: dir })
  }
  return found
}

export async function syncScanRoot(store: Store, root: ScanRoot): Promise<{ added: Project[]; missing: Project[] }> {
  const found = await scanRoot(root.path)
  const foundPaths = new Set(found.map((repo) => repo.path))

  const added: Project[] = []
  for (const repo of found) {
    if (store.projects.findByPath(repo.path)) continue
    added.push(store.projects.create({ name: repo.name, path: repo.path, source: 'scan', rootId: root.id, isActive: false }))
  }
  // 配下のタスクを道連れに消さないよう、見つからなくなったプロジェクトは削除せず報告だけする
  const missing = store.projects.list().filter((p) => p.rootId === root.id && !foundPaths.has(p.path))
  return { added, missing }
}

export async function resolveManualProject(inputPath: string): Promise<DiscoveredRepo> {
  const real = await fs.realpath(inputPath)
  const top = (await runGit(['rev-parse', '--show-toplevel'], real)).trim()
  // シンボリックリンク経由の二重登録を防ぐため、git の出力も realpath で正規化する
  const root = await fs.realpath(top)
  return { name: path.basename(root), path: root }
}

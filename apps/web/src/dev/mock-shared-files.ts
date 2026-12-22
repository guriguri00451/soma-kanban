import { validateSharedFiles, type Project } from '@soma-kanban/shared'

/** PATCH /api/projects/:id の sharedFiles をモックに反映する。不正なら false（本物のサーバと同じ検証） */
export function applySharedFilesPatch(project: Project, body: Record<string, unknown>): boolean {
  if (body.sharedFiles === undefined) return true
  const result = validateSharedFiles(body.sharedFiles)
  if (!result.ok) return false
  project.sharedFiles = result.value
  return true
}

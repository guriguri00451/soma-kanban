const PALETTE_SIZE = 8

/**
 * プロジェクト ID から決まる色。並び順や非表示切替で色が変わらないよう、
 * 配列の添字ではなく ID のハッシュで割り当てる。
 */
export function projectColor(projectId: string): string {
  let hash = 0
  for (const char of projectId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return `var(--color-project-${(hash % PALETTE_SIZE) + 1})`
}

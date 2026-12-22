import type { TaskAttachment } from '@soma-kanban/shared'

/** `?mock` の確認用。タスクごとの枚数を変えて「なし / 1 枚 / 上限」の見た目を一度に見られるようにする */
const SEED_COUNTS: Record<string, number> = { 't-2': 1, 't-4': 2, 't-5': 5 }

const HUES = [210, 20, 140, 280, 50]

/** 本物の PNG は用意せず、色違いの SVG を返す。`<img>` に出せれば表示の確認には十分 */
export function placeholderImage(index: number): Blob {
  const hue = HUES[index % HUES.length]
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="hsl(${hue} 60% 55%)"/><text x="320" y="260" font-size="120" text-anchor="middle" fill="white">${index + 1}</text></svg>`
  return new Blob([svg], { type: 'image/svg+xml' })
}

export function seedAttachments(): TaskAttachment[] {
  return Object.entries(SEED_COUNTS).flatMap(([taskId, count]) =>
    Array.from({ length: count }, (_, index): TaskAttachment => ({
      id: `att-${taskId}-${index}`,
      taskId,
      fileName: `screenshot-${index + 1}.png`,
      mime: 'image/png',
      sizeBytes: 120_000,
      createdAt: '2026-01-01T09:00:00.000Z',
      // 「編集済み」「元に戻す」の見た目を確かめられるよう、2 枚あるタスクの 1 枚目だけ赤ペン編集済みにする
      ...(taskId === 't-4' && index === 0 && { edited: { mime: 'image/png' as const, sizeBytes: 130_000, revision: 1, editedAt: '2026-01-01T10:00:00.000Z' } }),
    })),
  )
}

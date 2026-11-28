import type { TaskColumn } from '@soma-kanban/shared'
import { SHADOW_ITEM_MARKER_PROPERTY_NAME } from 'svelte-dnd-action'

/** svelte-dnd-action の `info.trigger`。ライブラリの enum に依存せず、純粋関数を単体で試せるよう文字列で持つ */
const TRIGGER_DROPPED_INTO_ZONE = 'droppedIntoZone'

export interface DropItem {
  id: string
  projectId: string
  /** 画面の列と DB 上の列がずれる（In Progress の列に review が同居する）ため、あれば列の判定に使う */
  column?: TaskColumn
}

/** svelte-dnd-action がドラッグ中に挿入する仮の置き場（実在のタスクではない）かどうか */
export function isShadowItem(item: object): boolean {
  return (item as Record<string, unknown>)[SHADOW_ITEM_MARKER_PROPERTY_NAME] === true
}

export interface MoveRequest {
  taskId: string
  column: TaskColumn
  order: number
}

/**
 * ドロップ後の列の並び（`items`）から、`tasks.move` に渡す `(taskId, column, order)` を求める。
 *
 * サーバの `order` は「移動先の **同じプロジェクト** の列の中での挿入位置」(repos.ts の move)。
 * 「すべて」表示では複数プロジェクトのカードが混ざるので、items 上の位置をそのまま使うと
 * ずれる。動かしたカードより前にある、同じプロジェクトのカードだけを数える。
 *
 * ドロップ確定（droppedIntoZone）以外のイベント、または対象が items に無いときは undefined。
 */
export function resolveMove(
  column: TaskColumn,
  items: readonly DropItem[],
  info: { id: string; trigger: string },
): MoveRequest | undefined {
  if (info.trigger !== TRIGGER_DROPPED_INTO_ZONE) return undefined
  const index = items.findIndex((item) => item.id === info.id)
  if (index < 0) return undefined
  const moved = items[index]
  if (!moved) return undefined
  // In Progress の列に同居している review のカードは、並べ替えだけで in_progress に戻すと未読マークが消える。
  // 列を変えないよう、元の列のまま動かす
  const targetColumn = column === 'in_progress' && moved.column === 'review' ? 'review' : column
  const order = items
    .slice(0, index)
    .filter((item) => item.projectId === moved.projectId && (item.column === undefined || item.column === targetColumn)).length
  return { taskId: moved.id, column: targetColumn, order }
}

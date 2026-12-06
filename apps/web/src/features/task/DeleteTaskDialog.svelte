<script lang="ts">
  import type { Task } from '@soma-kanban/shared'
  import { onDestroy, untrack } from 'svelte'
  import type { Stores } from '../../lib/stores'
  import { modal } from '../board/modal'
  import { deleteTask } from './delete-task'

  interface Props {
    task: Task
    stores: Stores
    onDeleted: (taskId: string) => void
    onClose: () => void
  }

  let { task, stores, onDeleted, onClose }: Props = $props()

  // 開いた時点のタスクに固定する。確認した相手と違うタスクを消さないため
  const targetId = untrack(() => task.id)

  const childCount = $derived(stores.tasks.items.filter((item) => item.parentId === targetId).length)

  let isDeleting = $state(false)
  let errorMessage = $state<string | null>(null)
  let isDestroyed = false
  onDestroy(() => (isDestroyed = true))

  function close(): void {
    // 送った削除は取り消せないので、応答が来るまで閉じさせない
    if (!isDeleting) onClose()
  }

  async function confirmDelete(): Promise<void> {
    if (isDeleting) return
    isDeleting = true
    errorMessage = null
    // 成功するとタスクがストアから消えてこの部品も壊れるので、先に控える
    const notifyDeleted = onDeleted
    const isRemoved = await deleteTask(targetId, stores)
    if (isRemoved) {
      notifyDeleted(targetId)
      return
    }
    // 別のタスクへ移っていたら、エラーは画面上部のバナーに残す
    if (isDestroyed) return
    errorMessage = stores.tasks.lastError?.message ?? 'タスクを削除できませんでした'
    stores.tasks.lastError = null
    isDeleting = false
  }
</script>

<!-- 内容はサーバの DELETE /api/tasks/:id の挙動（停止してから worktree を消す。N-004）。サーバを変えたらここも直す -->
<div class="backdrop" role="presentation">
  <div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-task-title" use:modal={{ onClose: close }}>
    <h2 id="delete-task-title">タスクを削除しますか？</h2>
    <p class="name">{task.title}</p>

    <h3>消えるもの（元に戻せません）</h3>
    <ul data-testid="delete-removed">
      <li>タスクと説明、添付画像</li>
      <li>セッションの履歴とログ、成果物と赤ペン指示の記録</li>
      {#if task.worktreePath}
        <li>
          未コミットの変更が無ければ、worktree はフォルダごと削除します（git が無視しているファイルも消えます）
          <span class="path">{task.worktreePath}</span>
        </li>
      {/if}
    </ul>

    <h3>止まるもの</h3>
    <ul>
      <li>このタスクの実行中のセッションと Play は停止します（実行中でも削除できます）</li>
    </ul>

    <h3>残るもの</h3>
    <ul data-testid="delete-kept">
      {#if task.branch}
        <li>ブランチ <span class="path">{task.branch}</span> とそのコミット</li>
      {/if}
      <li>保存済みの成果物（画像・動画）のファイル。画面からは見られなくなります</li>
      {#if !task.worktreePath}
        <li>プロジェクトのフォルダの中のファイル（このタスクの添付画像のコピーは消します）</li>
      {/if}
      {#if childCount > 0}
        <li>子タスク {childCount} 件。親のないタスクになり、実行中なら動き続けます</li>
      {/if}
    </ul>

    {#if task.worktreePath}
      <p class="note">
        削除前に worktree に未コミットの変更があれば、何も止めずに削除を中止します。停止の後で変更が見つかった場合や worktree を削除できない場合は、セッションと Play を止めたうえで削除を中止します（タスクと worktree は残ります）。管理フォルダの外にある worktree は残ります。
      </p>
    {/if}

    {#if errorMessage}
      <p class="error" role="alert">{errorMessage}</p>
    {/if}

    <div class="buttons">
      <button type="button" data-testid="delete-cancel" data-autofocus disabled={isDeleting} onclick={close}>やめる</button>
      <button type="button" class="danger" data-testid="delete-confirm" disabled={isDeleting} onclick={confirmDelete}>
        {isDeleting ? '削除中…' : '削除する'}
      </button>
    </div>
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    display: grid;
    place-items: center;
    background: var(--color-overlay);
    z-index: var(--z-modal);
  }

  .dialog {
    width: min(var(--dialog-width), calc(100vw - var(--space-5) * 2));
    max-height: calc(100vh - var(--space-5) * 2);
    overflow-y: auto;
    padding: var(--space-5);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-md);
    font-size: var(--font-size-sm);
    overflow-wrap: anywhere;
  }

  h2 {
    margin: 0 0 var(--space-2);
    font-size: var(--font-size-lg);
  }

  h3 {
    margin: var(--space-3) 0 var(--space-1);
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
  }

  .name {
    margin: 0;
    font-weight: var(--font-weight-bold);
  }

  ul {
    margin: 0;
    padding-left: var(--space-5);
  }

  .path {
    display: block;
    font-family: var(--font-mono);
  }

  .note {
    color: var(--color-text-muted);
  }

  .error {
    margin: var(--space-3) 0 0;
    padding: var(--space-2) var(--space-3);
    color: var(--color-danger);
    background: var(--color-danger-bg);
    border-radius: var(--radius-sm);
  }

  .buttons {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-2);
    margin-top: var(--space-4);
  }

  button {
    min-height: 2rem;
    padding: var(--space-1) var(--space-4);
    color: var(--color-text);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    cursor: pointer;
  }

  button.danger {
    color: var(--color-danger);
    background: var(--color-danger-bg);
    border-color: var(--color-danger);
  }

  button:disabled {
    opacity: 0.6;
    cursor: progress;
  }

  button:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>

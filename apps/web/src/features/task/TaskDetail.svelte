<script lang="ts">
  import type { UpdateTaskRequest } from '@soma-kanban/shared'
  import { untrack } from 'svelte'
  import EditTaskDialog from '../board/EditTaskDialog.svelte'
  import type { SubmitResult } from '../board/NewTaskDialog.svelte'
  import { TASK_STATUS_LABELS, taskStatus } from '../tasks/task-status'
  import type { TaskBodyProps } from './body-props'
  import DeleteTaskDialog from './DeleteTaskDialog.svelte'
  import DoneBody from './DoneBody.svelte'
  import PlaySection from './PlaySection.svelte'
  import { appendLogLine } from './progress-log'
  import PromptSection from './PromptSection.svelte'
  import { reworkDraftFor } from './review/rework-draft.svelte'
  import ReworkPanel from './review/ReworkPanel.svelte'
  import ReviewBody from './ReviewBody.svelte'
  import RunningBody from './RunningBody.svelte'
  import SessionsSection from './SessionsSection.svelte'
  import TerminalSection from './TerminalSection.svelte'
  import TodoBody from './TodoBody.svelte'
  import WaitingBody from './WaitingBody.svelte'

  // 呼び出し側がタスクごとに作り直す前提（{#key task.id}）。ここの状態は別のタスクへ持ち越さない
  interface Props extends TaskBodyProps {
    onDeleted: (taskId: string) => void
  }

  let { task, stores, api, ws, onDeleted }: Props = $props()

  const services = $derived({ task, stores, api, ws })
  const status = $derived(
    taskStatus(task, stores.sessions.forTask(task.id), stores.progress.entryFor(task.id)?.permission === true),
  )

  // 差し戻しは 1 件届いた時点でレビュー待ちを抜ける。残りの失敗が画面から消えないようにする
  const rework = $derived(reworkDraftFor(stores, task.id))

  // 状態が実行中⇔許可待ちを行き来しても消えないように、ログは中身の部品ではなくここで持つ
  let logLines = $state.raw<readonly string[]>([])
  $effect(() => {
    const line = stores.progress.lineFor(task.id)
    logLines = appendLogLine(untrack(() => logLines), line)
  })

  let isEditing = $state(false)
  let isConfirmingDelete = $state(false)

  // AI が足した子タスクはストアに無いことがある。確認ダイアログの件数を正しくするため取り直してから開く
  async function openDeleteDialog(): Promise<void> {
    await stores.tasks.load()
    isConfirmingDelete = true
  }

  // 親の AI が概要に計画を書いても画面のストアには届かないので、開く前に取り直す。古い概要のまま保存すると計画が消えるため
  async function openEditor(): Promise<void> {
    await stores.tasks.load()
    isEditing = true
  }

  async function updateTask(request: UpdateTaskRequest): Promise<SubmitResult> {
    const updated = await stores.tasks.update(task.id, request)
    if (updated) {
      isEditing = false
      return { ok: true }
    }
    // エラーはダイアログ内に出すので、画面上部のバナーとの二重表示を避ける
    const message = stores.tasks.lastError?.message ?? 'タスクを更新できませんでした'
    stores.tasks.lastError = null
    return { ok: false, message }
  }
</script>

<header class="head">
  <h2 data-testid="task-pane-title">{task.title}</h2>
  <div class="meta">
    <span class="pill" data-status={status} data-testid="task-pane-status">{TASK_STATUS_LABELS[status]}</span>
    {#if task.branch}
      <span class="branch" data-testid="task-pane-branch" title={task.branch}>{task.branch}</span>
    {/if}
    <button type="button" class="task-button edit" data-testid="task-edit" onclick={openEditor}>編集</button>
    <button type="button" class="task-button" data-testid="task-delete" onclick={openDeleteDialog}>削除</button>
  </div>
</header>

<div class="body">
  <PromptSection {...services} />

  {#if status !== 'review' && rework.error}
    <ReworkPanel {...services} />
  {/if}

  {#if status === 'todo'}
    <TodoBody {...services} />
  {:else if status === 'running'}
    <RunningBody {...services} {logLines} />
  {:else if status === 'waiting'}
    <WaitingBody {...services} />
  {:else if status === 'review'}
    <ReviewBody {...services} />
  {:else}
    <DoneBody {...services} />
  {/if}

  <!-- 状態が変わっても起動中のプレビューが作り直されないよう、状態ごとの中身の外に置く -->
  {#if status !== 'todo'}
    <PlaySection {...services} />
  {/if}

  <SessionsSection {...services} isDone={status === 'done'} />

  {#if status !== 'todo'}
    <TerminalSection {...services} />
  {/if}
</div>

{#if isConfirmingDelete}
  <DeleteTaskDialog {task} {stores} {onDeleted} onClose={() => (isConfirmingDelete = false)} />
{/if}

{#if isEditing}
  <EditTaskDialog {task} onSubmit={updateTask} attachments={{ api, store: stores.attachments }} onClose={() => (isEditing = false)} />
{/if}

<style>
  .head {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-4);
    border-bottom: var(--border-width) solid var(--color-border);
  }

  h2 {
    margin: 0;
    font-size: var(--font-size-lg);
    overflow-wrap: anywhere;
  }

  .meta {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
  }

  .branch {
    min-width: 0;
    overflow: hidden;
    color: var(--color-text-muted);
    font-family: var(--font-mono);
    font-size: var(--font-size-sm);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* 長いブランチ名があるときに縮むのはブランチ名だけにする。ボタンが縮むと文字が途中で折れる */
  .meta :global(.task-button) {
    flex: none;
    white-space: nowrap;
  }

  .edit {
    margin-left: auto;
  }

  .pill {
    flex: none;
    padding: 0 var(--space-2);
    border-radius: var(--radius-pill);
    font-size: var(--font-size-xs);
    white-space: nowrap;
  }

  .pill[data-status='waiting'] {
    color: var(--color-status-waiting);
    background: var(--color-status-waiting-bg);
  }

  .pill[data-status='review'] {
    color: var(--color-accent);
    background: var(--color-accent-bg);
  }

  .pill[data-status='running'] {
    color: var(--color-status-running);
    background: var(--color-status-running-bg);
  }

  .pill[data-status='todo'] {
    color: var(--color-text-muted);
    background: var(--color-surface-sunken);
  }

  .pill[data-status='done'] {
    color: var(--color-status-exited);
    background: var(--color-status-exited-bg);
  }

  .body {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    min-width: 0;
    padding: var(--space-4);
  }

  /* 中身の部品で共通の見た目。N-012b / N-012c が足す部品も同じクラスを使う */
  .body :global(.task-section h3) {
    margin: 0 0 var(--space-2);
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
  }

  .body :global(.task-muted) {
    margin: var(--space-1) 0 0;
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
  }

  .body :global(.task-error) {
    margin: 0;
    padding: var(--space-2) var(--space-3);
    color: var(--color-danger);
    background: var(--color-danger-bg);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-sm);
  }

  .head :global(.task-button),
  .body :global(.task-button) {
    min-height: 2rem;
    padding: var(--space-1) var(--space-4);
    color: var(--color-text);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
    cursor: pointer;
  }

  .body :global(.task-button.primary) {
    color: var(--color-accent-text);
    background: var(--color-accent);
    border-color: var(--color-accent);
  }

  .body :global(.task-button:disabled) {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .head :global(.task-button:focus-visible),
  .body :global(.task-button:focus-visible) {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>

<script lang="ts">
  import type { CreateTaskRequest, Task } from '@soma-kanban/shared'
  import NewTaskDialog, { type SubmitResult } from '../board/NewTaskDialog.svelte'
  import { projectColor } from '../board/project-color'
  import type { PendingAttachment } from '../../lib/stores/attachments.svelte'
  import type { TaskListSlotProps } from '../shell/pane-props'
  import { groupTasks, type TaskGroup } from './task-groups'
  import { taskHint } from './task-hint'
  import { TASK_STATUS_LABELS, taskStatus, type TaskStatus } from './task-status'

  let { stores, api, projectId, selectedTaskId, onSelectTask }: TaskListSlotProps = $props()

  let isNewTaskOpen = $state(false)
  // 利用者が開閉したグループだけを覚える。触っていないグループは既定の開閉に従う
  let toggled = $state<Partial<Record<TaskStatus, boolean>>>({})

  // 「すべて」では非表示のプロジェクトを混ぜない
  const tasks = $derived(
    stores.tasks.items.filter((task) =>
      projectId === null ? !stores.projects.isInactive(task.projectId) : task.projectId === projectId,
    ),
  )

  const statusOf = (task: Task): TaskStatus =>
    taskStatus(task, stores.sessions.forTask(task.id), stores.progress.entryFor(task.id)?.permission === true)

  const groups = $derived(groupTasks(tasks, statusOf))
  const projectNames = $derived(new Map(stores.projects.items.map((project) => [project.id, project.name])))

  // 通知などで畳んだ「完了」の中のタスクが選ばれても、選択中の行が見えるように開く
  const isOpen = (group: TaskGroup) =>
    toggled[group.status] ?? (group.status !== 'done' || group.rows.some((row) => row.task.id === selectedTaskId))

  const hintOf = (task: Task, status: TaskStatus) =>
    taskHint(status, {
      progressLine: stores.progress.lineFor(task.id),
      media: stores.media.forTask(task.id),
      sessionStatus: stores.sessions.aggregateStatus(task.id),
    })

  // 成果物の数はレビュー待ちの行にしか出さないので、その分だけ一度ずつ取りに行く。以降の追加は WS で届く
  const requestedMedia = new Set<string>()
  $effect(() => {
    for (const row of groups.flatMap((group) => group.rows)) {
      if (row.status !== 'review' || requestedMedia.has(row.task.id)) continue
      requestedMedia.add(row.task.id)
      void stores.media.load(row.task.id)
    }
  })

  async function createTask(request: CreateTaskRequest, files: PendingAttachment[] = []): Promise<SubmitResult> {
    const task = await stores.tasks.create(request)
    if (task) {
      isNewTaskOpen = false
      // 失敗してもタスクは作成済みなのでダイアログは閉じ、結果はバナーに出す
      if (files.length > 0) void stores.attachments.uploadMany(task.id, files)
      return { ok: true }
    }
    // エラーはダイアログ内に出すので、画面上部のバナーとの二重表示を避ける
    const message = stores.tasks.lastError?.message ?? 'タスクを作成できませんでした'
    stores.tasks.lastError = null
    return { ok: false, message }
  }

  // チャットの下書き用。ダイアログを閉じず、失敗はチャット側が固定文言で出すのでバナーには残さない
  async function createDraftTask(request: CreateTaskRequest): Promise<boolean> {
    const task = await stores.tasks.create(request)
    if (!task) stores.tasks.lastError = null
    return task !== undefined
  }
</script>

<div class="list">
  <div class="toolbar">
    <button type="button" class="new-task" onclick={() => (isNewTaskOpen = true)}>＋ 新規タスク</button>
  </div>

  {#if groups.length === 0}
    <p class="empty" data-testid="task-list-empty">タスクはまだありません。</p>
  {/if}

  {#each groups as group (group.status)}
    <section class="group" data-testid="task-group-{group.status}">
      <h3>
        <button
          type="button"
          class="group-head"
          aria-expanded={isOpen(group)}
          onclick={() => (toggled[group.status] = !isOpen(group))}
        >
          <span class="chevron" aria-hidden="true">▸</span>
          <span class="pill" data-status={group.status}>{TASK_STATUS_LABELS[group.status]}</span>
          <span class="count">{group.rows.length}</span>
        </button>
      </h3>

      {#if isOpen(group)}
        <ul>
          {#each group.rows as { task, status, depth } (task.id)}
            {@const hint = hintOf(task, status)}
            <li style:--depth={depth}>
              <button
                type="button"
                class="row"
                data-testid="task-row-{task.id}"
                data-depth={depth}
                aria-current={task.id === selectedTaskId ? 'true' : undefined}
                onclick={() => onSelectTask(task.id)}
              >
                {#if depth > 0}
                  <span class="branch-mark" aria-hidden="true">↳</span>
                {/if}
                <span class="pill" data-status={status}>{TASK_STATUS_LABELS[status]}</span>
                <span class="main">
                  <span class="title">{task.title}</span>
                  {#if projectId === null}
                    <span class="project">
                      <span class="dot" style:background={projectColor(task.projectId)} aria-hidden="true"></span>
                      {projectNames.get(task.projectId) ?? task.projectId}
                    </span>
                  {/if}
                </span>
                {#if hint}
                  <span class="hint" title={hint}>{hint}</span>
                {/if}
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/each}
</div>

{#if isNewTaskOpen}
  <NewTaskDialog
    projects={stores.projects.activeItems}
    initialProjectId={projectId}
    onSubmit={createTask}
    attachments={{ api, store: stores.attachments }}
    ai={stores.ai}
    {createDraftTask}
    onClose={() => (isNewTaskOpen = false)}
  />
{/if}

<style>
  .list {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding: var(--space-3) var(--space-4) var(--space-4);
  }

  .toolbar {
    display: flex;
    justify-content: flex-end;
  }

  .new-task {
    min-height: 2rem;
    padding: var(--space-1) var(--space-3);
    color: var(--color-accent-text);
    background: var(--color-accent);
    border: var(--border-width) solid var(--color-accent);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
    cursor: pointer;
  }

  .empty {
    margin: 0;
    color: var(--color-text-muted);
  }

  h3 {
    margin: 0 0 var(--space-2);
    font-size: var(--font-size-sm);
  }

  ul {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    margin-left: calc(var(--depth) * var(--space-5));
  }

  .group-head {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-1) 0;
    color: var(--color-text);
    background: transparent;
    border: none;
    font: inherit;
    cursor: pointer;
  }

  .chevron {
    color: var(--color-text-muted);
    transition: transform var(--duration-fast) var(--ease-standard);
  }

  .group-head[aria-expanded='true'] .chevron {
    transform: rotate(90deg);
  }

  .row {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    width: 100%;
    padding: var(--space-3);
    color: var(--color-text);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .row:hover {
    background: var(--color-surface-hover);
  }

  .row[aria-current='true'] {
    background: var(--color-accent-bg);
    border-color: var(--color-accent);
  }

  button:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  .branch-mark {
    color: var(--color-text-muted);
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

  .main {
    display: flex;
    flex: 3;
    flex-direction: column;
    min-width: 0;
  }

  .title {
    font-weight: var(--font-weight-medium);
    overflow-wrap: anywhere;
  }

  .project {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    color: var(--color-text-muted);
    font-size: var(--font-size-xs);
  }

  .dot {
    width: var(--space-2);
    height: var(--space-2);
    border-radius: var(--radius-pill);
  }

  /* 長い出力の一行がタイトルを押し潰さないよう、幅を分け合って省略する */
  .hint {
    flex: 2;
    min-width: 0;
    overflow: hidden;
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
    text-align: right;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>

<script lang="ts">
  import { MAX_TASK_DESCRIPTION_LENGTH, MAX_TASK_TITLE_LENGTH } from '@soma-kanban/shared'
  import ChatPanel from '../../board/chat/ChatPanel.svelte'
  import type { DraftCreator } from '../../board/chat/task-chat.svelte'
  import type { Stores } from '../../../lib/stores'
  import type { AgentPreset } from '@soma-kanban/shared'
  import { loadDefaultPresetId } from '../../terminal/default-preset'
  import { selectProposals } from './compose-tasks'
  import { runTask } from './run-task'

  interface Props {
    stores: Pick<Stores, 'projects' | 'tasks' | 'ai' | 'sessions'>
    listPresets: () => Promise<AgentPreset[]>
    /** 1 件作って成否を返す。失敗の表示はこの画面が固定文言で行う（バナーには残さない） */
    createTask: DraftCreator
    /** 選んだタスクを Run へ送る。画面遷移は呼び出し側（flow-nav）が持つ */
    onRun: (taskId: string) => void
  }

  let { stores, listPresets, createTask, onRun }: Props = $props()

  const MESSAGE_MANUAL_FAILED = 'タスクを作成できませんでした。内容を確認してもう一度試してください。'

  let chosenProjectId = $state('')
  let isCreateWorktree = $state(true)
  let selectedTaskId = $state<string | null>(null)
  let manualTitle = $state('')
  let manualDescription = $state('')
  let isManualOpen = $state(false)
  let isManualSubmitting = $state(false)
  let manualError = $state<string | null>(null)
  let isRunStarting = $state(false)
  let runError = $state<string | null>(null)

  // 絞り込み中のプロジェクトを初期値にし、消えたり非アクティブになったら先頭へ落とす
  const projectId = $derived.by(() => {
    const projects = stores.projects.activeItems
    if (projects.some((p) => p.id === chosenProjectId)) return chosenProjectId
    const selected = stores.projects.selectedProjectId
    if (selected !== null && projects.some((p) => p.id === selected)) return selected
    return projects[0]?.id ?? ''
  })

  const proposals = $derived(selectProposals(stores.tasks.items, projectId === '' ? null : projectId))
  // 選択中のタスクが消えた（実行された・削除された）ら選択を外す
  const selectedTask = $derived(proposals.find((task) => task.id === selectedTaskId))

  async function run(taskId: string): Promise<void> {
    // await の前に立てる。二重クリックで 2 つ起動しないようにするため
    if (isRunStarting) return
    isRunStarting = true
    runError = null
    try {
      const result = await runTask(taskId, { sessions: stores.sessions, listPresets, loadDefaultPresetId })
      if (result.ok) onRun(taskId)
      else runError = result.message
    } finally {
      isRunStarting = false
    }
  }

  async function submitManual(event: Event): Promise<void> {
    event.preventDefault()
    const title = manualTitle.trim()
    if (title === '' || projectId === '' || isManualSubmitting) return
    isManualSubmitting = true
    manualError = null
    try {
      const description = manualDescription.trim()
      const isCreated = await createTask({
        projectId,
        title,
        description: description === '' ? undefined : description,
        createWorktree: isCreateWorktree,
      })
      if (isCreated) {
        manualTitle = ''
        manualDescription = ''
        isManualOpen = false
      } else {
        manualError = MESSAGE_MANUAL_FAILED
      }
    } catch {
      manualError = MESSAGE_MANUAL_FAILED
    } finally {
      isManualSubmitting = false
    }
  }
</script>

<section class="compose" aria-label="タスクを組む" data-testid="compose-screen">
  <div class="pane chat-pane">
    <div class="pane-head">
      <h2>相談する</h2>
      <label class="project">
        <span>プロジェクト</span>
        <select value={projectId} onchange={(event) => (chosenProjectId = event.currentTarget.value)} disabled={stores.projects.activeItems.length === 0} aria-label="プロジェクト">
          {#each stores.projects.activeItems as project (project.id)}
            <option value={project.id}>{project.name}</option>
          {/each}
        </select>
      </label>
      <label class="check">
        <input type="checkbox" bind:checked={isCreateWorktree} />
        <span>worktree を作る</span>
      </label>
    </div>
    {#if projectId !== ''}
      <!-- key: プロジェクトを変えたら会話を持ち越さない（別リポジトリの文脈になるため） -->
      {#key projectId}
        <ChatPanel ai={stores.ai} {projectId} createWorktree={isCreateWorktree} {createTask} onAllCreated={() => {}} isFill />
      {/key}
    {:else}
      <p class="hint">プロジェクトを登録すると AI に相談できます。</p>
    {/if}
  </div>

  <div class="pane list-pane">
    <div class="pane-head">
      <h2>タスク案</h2>
      <button type="button" class="ghost" aria-expanded={isManualOpen} onclick={() => (isManualOpen = !isManualOpen)} data-testid="manual-toggle">
        手入力で作る
      </button>
    </div>

    {#if isManualOpen}
      <form class="manual" onsubmit={submitManual} data-testid="manual-form">
        <label>
          <span>タイトル <em>（必須）</em></span>
          <input type="text" bind:value={manualTitle} maxlength={MAX_TASK_TITLE_LENGTH} required autocomplete="off" />
        </label>
        <label>
          <span>説明</span>
          <textarea bind:value={manualDescription} rows="3" maxlength={MAX_TASK_DESCRIPTION_LENGTH}></textarea>
        </label>
        {#if manualError}<p class="error" role="alert">{manualError}</p>{/if}
        <button type="submit" class="primary" disabled={isManualSubmitting || manualTitle.trim() === '' || projectId === ''}>
          {isManualSubmitting ? '作成中…' : '作成'}
        </button>
      </form>
    {/if}

    {#if proposals.length === 0}
      <p class="hint" data-testid="proposals-empty">
        タスク案はまだありません。左で AI に相談するか、手入力で作ってください。
      </p>
    {:else}
      <ul class="proposals" role="radiogroup" aria-label="実行するタスクを選ぶ">
        {#each proposals as task (task.id)}
          <li>
            <label class="proposal" class:selected={task.id === selectedTaskId}>
              <input type="radio" name="proposal" value={task.id} bind:group={selectedTaskId} />
              <span class="text">
                <span class="title">{task.title}</span>
                {#if task.description}<span class="desc">{task.description}</span>{/if}
              </span>
            </label>
          </li>
        {/each}
      </ul>
    {/if}

    <div class="run">
      {#if runError}<p class="error" role="alert" data-testid="run-error">{runError}</p>{/if}
      <button type="button" class="primary" disabled={!selectedTask || isRunStarting} onclick={() => selectedTask && void run(selectedTask.id)} data-testid="run-button">
        {isRunStarting ? '起動中…' : '実行'}
      </button>
    </div>
  </div>
</section>

<style>
  .compose {
    display: grid;
    flex: 1;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: var(--space-4);
    min-height: 0;
    padding: var(--space-4);
  }

  .pane {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    min-width: 0;
    min-height: 0;
    padding: var(--space-4);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
  }

  .list-pane {
    overflow-y: auto;
  }

  .pane-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2) var(--space-3);
  }

  h2 {
    margin: 0;
    margin-inline-end: auto;
    font-size: var(--font-size-lg);
  }

  .project,
  .check {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
  }

  .hint {
    margin: 0;
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
  }

  .proposals {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .proposal {
    display: flex;
    align-items: flex-start;
    gap: var(--space-3);
    padding: var(--space-3);
    background: var(--color-bg);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
    cursor: pointer;
  }

  .proposal:hover {
    background: var(--color-surface-hover);
  }

  .proposal.selected {
    background: var(--color-accent-bg);
    border-color: var(--color-accent);
  }

  .proposal:has(:focus-visible) {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  .text {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    min-width: 0;
  }

  .title {
    font-weight: var(--font-weight-bold);
    overflow-wrap: anywhere;
  }

  .desc {
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }

  .manual {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .manual label {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
  }

  .manual em {
    font-style: normal;
  }

  input[type='text'],
  textarea,
  select {
    min-width: 0;
    padding: var(--space-2);
    color: var(--color-text);
    background: var(--color-bg);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-md);
  }

  textarea {
    resize: vertical;
  }

  .run {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: var(--space-2);
    margin-top: auto;
  }

  .error {
    margin: 0;
    min-width: 0;
    overflow-wrap: anywhere;
    padding: var(--space-2) var(--space-3);
    color: var(--color-danger);
    background: var(--color-danger-bg);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-sm);
  }

  button {
    align-self: flex-end;
    min-height: 2.5rem;
    padding: var(--space-1) var(--space-4);
    color: var(--color-text);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-md);
    cursor: pointer;
  }

  button.primary {
    color: var(--color-accent-text);
    background: var(--color-accent);
    border-color: var(--color-accent);
  }

  button.ghost {
    min-height: 2rem;
    font-size: var(--font-size-sm);
  }

  button:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  input:focus-visible,
  textarea:focus-visible,
  select:focus-visible,
  button:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  /* 狭い画面では縦に積み、画面全体をスクロールさせる。チャット欄は固定の高さを持たせる */
  @media (max-width: 800px) {
    .compose {
      display: flex;
      flex-direction: column;
      padding: var(--space-2);
      overflow-y: auto;
    }

    .pane {
      flex: none;
      padding: var(--space-3);
    }

    .list-pane {
      overflow-y: visible;
    }
  }
</style>

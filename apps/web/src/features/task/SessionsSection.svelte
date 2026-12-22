<script lang="ts">
  import type { AgentPreset, Session } from '@soma-kanban/shared'
  import { onMount } from 'svelte'
  import { aggregateSessionStatus } from '../../lib/stores/sessions.svelte'
  import { STATUS_VIEWS } from '../board/status'
  import { pickDefaultPreset } from '../flow/compose/run-task'
  import { loadDefaultPresetId } from '../terminal/default-preset'
  import type { TaskBodyProps } from './body-props'
  import { addSession } from './start-task'

  interface Props extends TaskBodyProps {
    isDone: boolean
  }

  let { task, stores, api, isDone }: Props = $props()

  let presets = $state<AgentPreset[]>([])
  let hasPresetError = $state(false)
  // 既定プリセットは選択の初期値にするだけ。保存するのは設定画面（旧ターミナルパネルと同じ）
  let pickedPresetId = $state('')
  let isStarting = $state(false)
  let errorMessage = $state<string | null>(null)
  let stoppingIds = $state.raw<readonly string[]>([])

  onMount(() => {
    api.listPresets().then(
      (loaded) => {
        presets = loaded
        pickedPresetId = pickDefaultPreset(loaded, loadDefaultPresetId())?.id ?? ''
      },
      () => (hasPresetError = true),
    )
  })

  const liveSessions = $derived(
    stores.sessions.forTask(task.id).filter((session) => session.status !== 'exited' && session.status !== 'orphaned'),
  )

  const presetNameOf = (session: Session) => presets.find((preset) => preset.id === session.presetId)?.name ?? session.presetId
  const statusOf = (session: Session) => STATUS_VIEWS[aggregateSessionStatus([session]) as keyof typeof STATUS_VIEWS].label

  async function stop(sessionId: string): Promise<void> {
    if (stoppingIds.includes(sessionId)) return
    stoppingIds = [...stoppingIds, sessionId]
    await stores.sessions.stop(sessionId)
    stoppingIds = stoppingIds.filter((id) => id !== sessionId)
  }

  async function start(): Promise<void> {
    if (isStarting || pickedPresetId === '') return
    isStarting = true
    errorMessage = null
    const result = await addSession(task.id, pickedPresetId, stores)
    if (!result.ok) errorMessage = result.message
    isStarting = false
  }
</script>

<!-- 完了したタスクには起動させない。残っているセッションは止められるようにする -->
{#if !isDone || liveSessions.length > 0}
  <section class="task-section" data-testid="task-sessions">
    <h3>セッション</h3>
    {#if liveSessions.length > 0}
      <ul>
        {#each liveSessions as session (session.id)}
          <li data-session-id={session.id}>
            <span class="name">{presetNameOf(session)}（{statusOf(session)}）</span>
            <button
              type="button"
              class="task-button"
              data-testid="session-stop"
              aria-label="停止: {presetNameOf(session)}"
              disabled={stoppingIds.includes(session.id)}
              onclick={() => stop(session.id)}
            >
              停止
            </button>
          </li>
        {/each}
      </ul>
    {/if}

    {#if !isDone}
      {#if presets.length > 0}
        <div class="add">
          <select aria-label="プリセット" data-testid="session-preset" bind:value={pickedPresetId} disabled={isStarting}>
            {#each presets as preset (preset.id)}
              <option value={preset.id}>{preset.name}</option>
            {/each}
          </select>
          <button type="button" class="task-button" data-testid="session-add" disabled={isStarting} onclick={start}>
            {isStarting ? '起動中…' : liveSessions.length > 0 ? 'セッションを追加' : 'このプリセットで起動'}
          </button>
        </div>
      {:else}
        <p class="task-muted">{hasPresetError ? 'プリセットを読み込めませんでした' : '設定からエージェントを追加してください'}</p>
      {/if}
      {#if errorMessage}
        <p class="task-error" role="alert">{errorMessage}</p>
      {/if}
    {/if}
  </section>
{/if}

<style>
  ul {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    margin: 0 0 var(--space-2);
    padding: 0;
    list-style: none;
  }

  li,
  .add {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
  }

  .name {
    flex: 1;
    min-width: 0;
    font-size: var(--font-size-sm);
    overflow-wrap: anywhere;
  }

  select {
    min-width: 0;
    padding: var(--space-1) var(--space-2);
    color: var(--color-text);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
  }
</style>

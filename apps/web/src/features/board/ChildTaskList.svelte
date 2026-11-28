<script lang="ts">
  import type { ChildTaskStatus } from '@soma-kanban/shared'
  import type { ApiClient } from '../../lib/api/client'
  import { ORCHESTRATION_STATE_VIEWS, ROLE_LABELS } from './orchestration'

  interface Props {
    api: ApiClient
    parentId: string
    /** 子の状態が変わったら再取得するための印。WS で更新されたストアの内容から親が作る */
    version: string
    onOpenTerminal: (taskId: string) => void
  }

  let { api, parentId, version, onOpenTerminal }: Props = $props()

  type LoadState =
    | { kind: 'loading' }
    | { kind: 'error'; message: string }
    | { kind: 'ready'; children: ChildTaskStatus[] }

  let state = $state<LoadState>({ kind: 'loading' })
  /** 連続で再取得したとき、古い応答が新しい表示を上書きしないための番号 */
  let requestSeq = 0

  async function load(): Promise<void> {
    const seq = ++requestSeq
    try {
      const response = await api.listChildTasks(parentId)
      if (seq === requestSeq) state = { kind: 'ready', children: response.children }
    } catch (error) {
      if (seq === requestSeq) state = { kind: 'error', message: error instanceof Error ? error.message : String(error) }
    }
  }

  $effect(() => {
    void version
    // 再取得中も前の一覧を残す（チラつきを避ける）。初回だけ loading を見せる
    void load()
  })

  /** 判断材料は末尾の 1 行だけ。長い出力はターミナルで読む */
  function lastLine(tail: string | undefined): string | undefined {
    const line = tail?.split('\n').map((l) => l.trim()).filter((l) => l !== '').pop()
    return line === '' ? undefined : line
  }
</script>

<div class="children" data-testid="child-list">
  {#if state.kind === 'loading'}
    <p class="note" role="status" data-testid="child-list-loading">子の状態を読み込み中…</p>
    <div class="skeleton" aria-hidden="true"></div>
  {:else if state.kind === 'error'}
    <div class="error" role="alert" data-testid="child-list-error">
      <span>子の状態を取得できませんでした: {state.message}</span>
      <button type="button" class="retry" onclick={() => void load()}>再試行</button>
    </div>
  {:else if state.children.length === 0}
    <p class="note" data-testid="child-list-empty">子はまだいません</p>
  {:else}
    <ul aria-label="子タスク">
      {#each state.children as child (child.task.id)}
        {@const view = ORCHESTRATION_STATE_VIEWS[child.task.orchestrationState ?? 'pending']}
        {@const isBlocked = child.task.orchestrationState === 'blocked'}
        <li>
          <button
            type="button"
            class="row"
            class:blocked={isBlocked}
            data-state={child.task.orchestrationState ?? 'pending'}
            aria-label="ターミナルを開く: {child.task.title}"
            onclick={() => onOpenTerminal(child.task.id)}
          >
            <span class="row-head">
              <span class="state state-{child.task.orchestrationState ?? 'pending'}"><span aria-hidden="true">{view.glyph}</span> {view.label}</span>
              {#if child.task.role}<span class="role">{ROLE_LABELS[child.task.role]}</span>{/if}
              <span class="child-title">{child.task.title}</span>
            </span>
            {#if isBlocked && lastLine(child.outputTail)}
              <span class="tail">{lastLine(child.outputTail)}</span>
            {/if}
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .children {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    padding-top: var(--space-2);
    border-top: var(--border-width) dashed var(--color-border);
  }

  .note {
    margin: 0;
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .skeleton {
    height: 2.25rem;
    background: var(--color-surface-sunken);
    border-radius: var(--radius-sm);
    animation: pulse 1.2s ease-in-out infinite;
  }

  @keyframes pulse {
    50% {
      opacity: 0.5;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .skeleton {
      animation: none;
    }
  }

  .error {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2);
    font-size: var(--font-size-xs);
    color: var(--color-status-failed);
    background: var(--color-status-failed-bg);
    border-radius: var(--radius-sm);
    overflow-wrap: anywhere;
  }

  .retry {
    padding: 0 var(--space-2);
    color: inherit;
    background: transparent;
    border: var(--border-width) solid currentcolor;
    border-radius: var(--radius-sm);
    font: inherit;
    cursor: pointer;
  }

  ul {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .row {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    width: 100%;
    min-height: 2rem;
    padding: var(--space-1) var(--space-2);
    color: var(--color-text);
    text-align: left;
    background: var(--color-surface-sunken);
    border: var(--border-width) solid transparent;
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-xs);
    cursor: pointer;
  }

  .row:hover {
    background: var(--color-surface-hover);
  }

  .row:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  /* blocked は親の対応待ち。一覧の中でも最初に目に入るよう枠と背景を変える */
  .row.blocked {
    background: var(--color-status-failed-bg);
    border-color: var(--color-status-failed);
  }

  .row-head {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
    min-width: 0;
  }

  .state {
    flex: none;
    font-weight: var(--font-weight-bold);
    white-space: nowrap;
  }
  .state-running,
  .state-rework {
    color: var(--color-status-running);
  }
  .state-blocked,
  .state-failed {
    color: var(--color-status-failed);
  }
  .state-merged {
    color: var(--color-status-exited);
  }
  .state-pending {
    color: var(--color-text-muted);
  }

  .role {
    flex: none;
    color: var(--color-text-muted);
  }

  .child-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tail {
    font-family: var(--font-mono);
    color: var(--color-status-failed);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>

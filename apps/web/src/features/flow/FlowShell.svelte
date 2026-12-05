<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { ApiClient } from '../../lib/api/client'
  import type { WsClient } from '../../lib/api/ws'
  import type { Stores } from '../../lib/stores'
  import { FLOW_STAGES, FLOW_STAGE_LABELS, type FlowNavState, type FlowStage } from './flow-nav'
  import RunView from './run/RunView.svelte'

  interface Props {
    nav: FlowNavState
    /** 選択中タスクの表示名。ステップバーの右に出して「今どれを見ているか」を示す */
    taskTitle?: string
    onSelectStage: (stage: FlowStage) => void
    onToggleBoard: () => void
    /** 段階ごとの差し込み口。後続タスク（F-004 以降）がここへ中身を入れる */
    compose?: Snippet
    run?: Snippet<[taskId: string | null]>
    review?: Snippet<[taskId: string | null]>
    done?: Snippet<[taskId: string | null]>
    board: Snippet
    /** 3つそろえて渡すと、`run` が無いときに Run の進捗ビューを出す */
    stores?: Stores
    ws?: WsClient
    api?: ApiClient
  }

  let { nav, taskTitle, onSelectStage, onToggleBoard, compose, run, review, done, board, stores, ws, api }: Props = $props()

  const stageIndex = $derived(FLOW_STAGES.indexOf(nav.stage))
</script>

<div class="shell">
  <nav class="stepbar" aria-label="作業の段階">
    <ol class="steps">
      {#each FLOW_STAGES as stage, index (stage)}
        <li>
          <button
            type="button"
            class="step"
            class:passed={!nav.isBoard && index < stageIndex}
            aria-current={!nav.isBoard && stage === nav.stage ? 'step' : undefined}
            data-testid="step-{stage}"
            onclick={() => onSelectStage(stage)}
          >
            <span class="num" aria-hidden="true">{index + 1}</span>
            <span class="label">{FLOW_STAGE_LABELS[stage]}</span>
          </button>
        </li>
      {/each}
    </ol>
    {#if taskTitle && !nav.isBoard}<span class="task" title={taskTitle}>{taskTitle}</span>{/if}
    <button type="button" class="board-toggle" aria-pressed={nav.isBoard} data-testid="board-toggle" onclick={onToggleBoard}>
      ボード
    </button>
  </nav>

  <div class="body" data-testid="flow-body">
    {#if nav.isBoard}
      {@render board()}
    {:else if nav.stage === 'compose'}
      {#if compose}{@render compose()}{:else}{@render placeholder('Compose', 'チャットとタスク案がここに入ります')}{/if}
    {:else if nav.stage === 'run'}
      {#if run}{@render run(nav.taskId)}{:else if stores && ws && api}<RunView taskId={nav.taskId} {stores} {ws} {api} />{:else}{@render placeholder('Run', '進捗ビューがここに入ります')}{/if}
    {:else if nav.stage === 'review'}
      {#if review}{@render review(nav.taskId)}{:else}{@render placeholder('Review', 'レビュー画面がここに入ります')}{/if}
    {:else if done}
      {@render done(nav.taskId)}
    {:else}
      {@render placeholder('Done', '完了（push と PR）の画面がここに入ります')}
    {/if}
  </div>
</div>

{#snippet placeholder(name: string, hint: string)}
  <section class="placeholder" aria-label="{name} 画面（仮）">
    <h2>{name}</h2>
    <p>{hint}</p>
    {#if nav.taskId}<p class="task-id">タスク: {taskTitle ?? nav.taskId}</p>{/if}
  </section>
{/snippet}

<style>
  .shell {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
  }

  .stepbar {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-4);
    background: var(--color-surface);
    border-bottom: var(--border-width) solid var(--color-border);
  }

  /* 狭い画面ではステップバーだけを横スクロールにして、ヘッダーや本文を押し広げない */
  .steps {
    display: flex;
    gap: var(--space-1);
    flex: 0 1 auto;
    min-width: 0;
    margin: 0;
    padding: 0;
    list-style: none;
    overflow-x: auto;
  }

  .step,
  .board-toggle {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex: none;
    min-height: 2rem;
    padding: var(--space-1) var(--space-3);
    color: var(--color-text-muted);
    background: transparent;
    border: var(--border-width) solid transparent;
    border-radius: var(--radius-pill);
    font: inherit;
    font-size: var(--font-size-sm);
    white-space: nowrap;
    cursor: pointer;
  }

  .step:hover,
  .board-toggle:hover {
    background: var(--color-surface-hover);
  }

  .step:focus-visible,
  .board-toggle:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  .num {
    display: inline-grid;
    place-items: center;
    width: 1.25rem;
    height: 1.25rem;
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-pill);
    font-size: var(--font-size-xs);
  }

  .step.passed {
    color: var(--color-text);
  }

  .step[aria-current='step'] {
    color: var(--color-accent-text);
    background: var(--color-accent);
    font-weight: var(--font-weight-bold);
  }

  .step[aria-current='step'] .num {
    border-color: currentColor;
  }

  .task {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .board-toggle {
    margin-inline-start: auto;
    color: var(--color-text);
    border-color: var(--color-border);
  }

  .board-toggle[aria-pressed='true'] {
    background: var(--color-surface-hover);
    font-weight: var(--font-weight-bold);
  }

  /* 375px 幅でも 4 段階 + ボードボタンが収まるよう、現在の段階以外はラベルを畳んで番号だけにする */
  @media (max-width: 480px) {
    .stepbar {
      gap: var(--space-1);
      padding-inline: var(--space-2);
    }

    .step:not([aria-current='step']) .label,
    .task {
      display: none;
    }

    .step {
      padding-inline: var(--space-2);
    }
  }

  .body {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
  }

  .placeholder {
    padding: var(--space-6) var(--space-4);
    color: var(--color-text-muted);
  }

  .placeholder h2 {
    margin: 0 0 var(--space-2);
    color: var(--color-text);
    font-size: var(--font-size-lg);
  }

  .placeholder p {
    margin: 0 0 var(--space-1);
  }
</style>

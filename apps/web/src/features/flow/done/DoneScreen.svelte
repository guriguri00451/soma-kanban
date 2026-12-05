<script lang="ts">
  import { onMount } from 'svelte'
  import type { FinishPreview } from '@soma-kanban/shared'
  import type { ApiClient } from '../../../lib/api/client'
  import { classifyFinishError, toSafeExternalUrl } from './finish-state'

  interface Props {
    taskId: string
    api: ApiClient
  }

  let { taskId, api }: Props = $props()

  let preview = $state<FinishPreview | undefined>()
  let isLoading = $state(true)
  let loadError = $state<string | undefined>()
  let isSubmitting = $state(false)
  let submitError = $state<string | undefined>()
  /** HEAD 不一致で取り直した直後。再確認するまで出し続ける */
  let hasChanged = $state(false)
  /** 完了済み・実行中の 409。「内容が変わりました」とは別に出し、再送はさせない */
  let conflictMessage = $state<string | undefined>()
  let prUrl = $state<string | undefined>()

  const safePrUrl = $derived(prUrl === undefined ? undefined : toSafeExternalUrl(prUrl))
  const canConfirm = $derived(!!preview?.canCreatePr && !isSubmitting && conflictMessage === undefined && prUrl === undefined)

  async function loadPreview(): Promise<void> {
    isLoading = true
    loadError = undefined
    try {
      preview = await api.getFinishPreview(taskId)
    } catch (error) {
      preview = undefined
      loadError = error instanceof Error ? error.message : String(error)
    } finally {
      isLoading = false
    }
  }

  onMount(() => {
    void loadPreview()
  })

  async function confirm(): Promise<void> {
    // disabled 属性は描画後にしか効かないので、同じ tick の連打はここで止める
    if (!preview || !canConfirm) return
    isSubmitting = true
    submitError = undefined
    try {
      const result = await api.finishTask(taskId, { expectedHead: preview.headSha })
      hasChanged = false
      // merge の結果表示は新 UI の完了処理で扱う。この画面が使われる間、サーバは pr しか返さない
      if (result.mode === 'pr') prUrl = result.prUrl
    } catch (error) {
      const failure = classifyFinishError(error)
      if (failure.kind === 'head_mismatch') {
        hasChanged = true
        await loadPreview()
      } else if (failure.kind === 'conflict') {
        conflictMessage = failure.message
      } else {
        submitError = failure.message
      }
    } finally {
      isSubmitting = false
    }
  }

  async function recheck(): Promise<void> {
    conflictMessage = undefined
    hasChanged = false
    await loadPreview()
  }
</script>

<section class="screen" aria-label="完了" aria-busy={isLoading || isSubmitting}>
  <h2>完了（push と PR）</h2>

  {#if prUrl !== undefined}
    <div class="notice success" role="status" data-testid="done-success">
      <p>push して PR を作りました</p>
      {#if safePrUrl}
        <a href={safePrUrl} target="_blank" rel="noopener noreferrer" data-testid="done-pr-link">{safePrUrl}</a>
      {:else}
        <p class="warn" data-testid="done-pr-unsafe">PR の URL を安全に開けない形式だったので、リンクにしていません</p>
      {/if}
    </div>
  {:else if isLoading && !preview}
    <p class="muted" data-testid="done-loading">プレビューを読み込み中…</p>
  {:else if loadError}
    <div class="notice danger" role="alert" data-testid="done-load-error">
      <p>プレビューを取得できませんでした: {loadError}</p>
      <button type="button" onclick={() => void loadPreview()}>もう一度読み込む</button>
    </div>
  {:else if preview}
    {#if hasChanged}
      <p class="notice warning" role="status" data-testid="done-changed">
        内容が変わりました。ブランチが確認のあとに更新されたので、最新のプレビューに取り直しました。もう一度確認してください
      </p>
    {/if}

    <dl class="summary" data-testid="done-preview">
      <div>
        <dt>ブランチ</dt>
        <dd><code>{preview.branch}</code></dd>
      </div>
      <div>
        <dt>基準ブランチ</dt>
        <dd><code>{preview.baseBranch}</code></dd>
      </div>
      <div>
        <dt>コミット数</dt>
        <dd>{preview.commitCount}</dd>
      </div>
    </dl>

    <div class="diff">
      <h3>差分の要約</h3>
      {#if preview.diffStat}
        <pre data-testid="done-diffstat">{preview.diffStat}</pre>
      {:else}
        <p class="muted">差分はありません</p>
      {/if}
    </div>

    {#if !preview.canCreatePr}
      <p class="notice danger" role="alert" data-testid="done-blocked">{preview.blockedReason ?? 'PR を作れません'}</p>
    {/if}

    {#if conflictMessage}
      <div class="notice warning" role="alert" data-testid="done-conflict">
        <p>{conflictMessage}</p>
        <button type="button" onclick={() => void recheck()}>状態を確認し直す</button>
      </div>
    {/if}

    {#if submitError}
      <p class="notice danger" role="alert" data-testid="done-submit-error">{submitError}</p>
    {/if}

    <div class="actions">
      <button type="button" class="confirm" data-testid="done-confirm" disabled={!canConfirm} onclick={() => void confirm()}>
        {isSubmitting ? '送信中…' : 'push して PR を作る'}
      </button>
    </div>
    <p class="muted hint">push するのはこのタスクの作業ブランチだけです</p>
  {/if}
</section>

<style>
  .screen {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: var(--space-3);
    min-height: 0;
    min-width: 0;
    box-sizing: border-box;
    padding: var(--space-4);
    overflow-y: auto;
  }
  h2,
  h3 {
    margin: 0;
  }
  h2 {
    font-size: var(--font-size-lg);
  }
  h3 {
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }
  .muted {
    margin: 0;
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
  }
  .summary {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
    gap: var(--space-3);
    margin: 0;
    padding: var(--space-3);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
  }
  dt {
    color: var(--color-text-muted);
    font-size: var(--font-size-xs);
  }
  dd {
    margin: var(--space-1) 0 0;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  code,
  pre {
    font-family: var(--font-mono);
    font-size: var(--font-size-sm);
  }
  .diff {
    display: grid;
    gap: var(--space-2);
  }
  pre {
    margin: 0;
    padding: var(--space-3);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
    overflow-x: auto;
  }
  .notice {
    display: grid;
    gap: var(--space-2);
    justify-items: start;
    margin: 0;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-sm);
    overflow-wrap: anywhere;
  }
  .notice p {
    margin: 0;
  }
  .danger {
    background: var(--color-danger-bg);
    color: var(--color-danger);
  }
  .warning {
    background: var(--color-warning-bg);
    color: var(--color-warning);
  }
  .success {
    background: var(--color-success-bg);
    color: var(--color-success);
  }
  .success a {
    color: inherit;
    font-weight: var(--font-weight-bold);
  }
  .actions {
    display: flex;
  }
  .hint {
    font-size: var(--font-size-xs);
  }
  button {
    font: inherit;
    font-size: var(--font-size-sm);
    padding: var(--space-1) var(--space-3);
    background: var(--color-surface);
    color: var(--color-text);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    cursor: pointer;
  }
  button:hover:not(:disabled) {
    background: var(--color-surface-hover);
  }
  button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  button:focus-visible,
  a:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
  .confirm {
    padding-inline: var(--space-5);
    background: var(--color-accent);
    border-color: var(--color-accent);
    color: var(--color-accent-text);
    font-weight: var(--font-weight-bold);
  }
  .confirm:hover:not(:disabled) {
    background: var(--color-accent);
    filter: brightness(1.1);
  }
  @media (max-width: 480px) {
    .actions,
    .confirm {
      width: 100%;
    }
  }
</style>

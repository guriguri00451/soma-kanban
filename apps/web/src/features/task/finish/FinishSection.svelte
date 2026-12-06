<script lang="ts">
  import type { FinishPreview } from '@soma-kanban/shared'
  import { untrack } from 'svelte'
  import type { TaskBodyProps } from '../body-props'
  import { finishRunFor } from './finish-run.svelte'
  import FinishResult from './FinishResult.svelte'

  let { task, stores, api, onBack }: TaskBodyProps & { onBack: () => void } = $props()

  const run = $derived(finishRunFor(stores, task.id))

  let loaded = $state.raw<{ preview: FinishPreview; revision: number } | undefined>()
  let isLoading = $state(true)
  let loadError = $state<string | undefined>()
  let latestRequest = 0

  const preview = $derived(loaded?.preview)
  const isMerge = $derived(preview?.mode === 'merge')
  const canConfirm = $derived(
    !!preview?.canCreatePr &&
      !isLoading &&
      loaded?.revision === run.previewRevision &&
      !run.isSubmitting &&
      run.conflictMessage === undefined &&
      !run.result,
  )

  async function loadPreview(revision: number): Promise<void> {
    const request = ++latestRequest
    isLoading = true
    loadError = undefined
    try {
      const fetched = await api.getFinishPreview(task.id)
      if (request === latestRequest) loaded = { preview: fetched, revision }
    } catch (error) {
      if (request !== latestRequest) return
      loaded = undefined
      loadError = error instanceof Error ? error.message : String(error)
    } finally {
      if (request === latestRequest) isLoading = false
    }
  }

  $effect(() => {
    const revision = run.previewRevision
    // task の取り直しなどでプレビューを読み直さないよう、きっかけは revision だけにする
    untrack(() => void loadPreview(revision))
  })

  function confirm(): void {
    if (!preview || !canConfirm) return
    void run.submit(api, stores.tasks, task.id, preview.headSha)
  }

  function recheck(): void {
    run.recheck()
    // 別の画面で完了していた場合に、完了の表示へ切り替える
    void stores.tasks.load()
  }
</script>

<section class="task-section finish" data-testid="finish-section" aria-busy={isLoading || run.isSubmitting}>
  <h3>完了処理{preview ? `（${isMerge ? 'merge' : 'PR'}）` : ''}</h3>

  {#if run.result}
    <FinishResult result={run.result} />
  {:else if isLoading && !preview}
    <p class="task-muted" data-testid="done-loading">プレビューを読み込み中…</p>
  {:else if loadError}
    <div class="notice danger" role="alert" data-testid="done-load-error">
      <p>プレビューを取得できませんでした: {loadError}</p>
      <button type="button" class="task-button" onclick={() => void loadPreview(run.previewRevision)}>もう一度読み込む</button>
    </div>
  {:else if preview}
    {#if run.hasChanged}
      <p class="notice warning" role="status" data-testid="done-changed">
        内容が変わりました。確認のあとにブランチか基準ブランチなどが更新されたので、プレビューを取り直します。もう一度確認してください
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

    {#if preview.diffStat}
      <pre data-testid="done-diffstat">{preview.diffStat}</pre>
    {:else}
      <p class="task-muted">差分はありません</p>
    {/if}

    {#if !preview.canCreatePr}
      <p class="notice danger" role="alert" data-testid="done-blocked">
        {preview.blockedReason ?? (isMerge ? 'マージできません' : 'PR を作れません')}
      </p>
    {/if}

    {#if run.conflictMessage}
      <div class="notice warning" role="alert" data-testid="done-conflict">
        <p>{run.conflictMessage}</p>
        <button type="button" class="task-button" data-testid="done-recheck" onclick={recheck}>状態を確認し直す</button>
      </div>
    {/if}

    {#if run.submitError}
      <p class="notice danger" role="alert" data-testid="done-submit-error">{run.submitError}</p>
    {/if}

    <p class="plan" data-testid="done-plan">
      {#if isMerge}
        <strong>{preview.commitCount} コミット</strong>を <strong>{preview.baseBranch}</strong> にマージして、そのまま push します。push は取り消せません。
      {:else}
        作業ブランチだけを push して、{preview.baseBranch} への PR を作ります。
      {/if}
    </p>
  {/if}

  <div class="actions">
    {#if preview && !run.result}
      <button type="button" class="task-button primary" data-testid="done-confirm" disabled={!canConfirm} onclick={confirm}>
        {run.isSubmitting ? '送信中…' : isMerge ? `${preview.baseBranch} にマージする` : 'PR を作る'}
      </button>
    {/if}
    <button type="button" class="task-button" data-testid="finish-back" disabled={run.isSubmitting} onclick={onBack}>
      レビューに戻る
    </button>
  </div>
</section>

<style>
  .finish {
    display: grid;
    gap: var(--space-3);
    min-width: 0;
  }

  .finish h3 {
    margin: 0;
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
    min-width: 0;
    margin: var(--space-1) 0 0;
    overflow-wrap: anywhere;
  }

  code,
  pre {
    font-family: var(--font-mono);
    font-size: var(--font-size-sm);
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

  .notice p,
  .plan {
    margin: 0;
  }

  .plan {
    font-size: var(--font-size-sm);
    overflow-wrap: anywhere;
  }

  .danger {
    color: var(--color-danger);
    background: var(--color-danger-bg);
  }

  .warning {
    color: var(--color-warning);
    background: var(--color-warning-bg);
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }
</style>

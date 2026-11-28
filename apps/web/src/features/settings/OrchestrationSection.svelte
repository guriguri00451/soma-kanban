<script lang="ts">
  import {
    ORCHESTRATION_PRESET_SLOTS,
    RECOMMENDED_MODEL_FAMILIES,
    type AgentPreset,
    type OrchestrationPresetSettings,
    type OrchestrationPresetSlot,
  } from '@soma-kanban/shared'
  import { onMount } from 'svelte'
  import type { ApiClient } from '../../lib/api/client'

  interface Props {
    api: ApiClient
  }

  let { api }: Props = $props()

  const SLOT_LABELS: Record<OrchestrationPresetSlot, { name: string; description: string }> = {
    coordinator: { name: 'coordinator', description: '子タスクを振り分ける親' },
    worker: { name: '実装', description: 'コードを書く子' },
    investigator: { name: '調査', description: '調べものをする子' },
    final_review: { name: '最終レビュー', description: '統合後の確認' },
  }
  const FAMILY_LABELS = { sonnet: 'Sonnet', opus: 'Opus' } as const

  type LoadState = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready' }

  let loadState = $state<LoadState>({ kind: 'loading' })
  let presets = $state<AgentPreset[]>([])
  let assigned = $state<OrchestrationPresetSettings>({})
  let isSaving = $state(false)
  let saveMessage = $state<{ kind: 'saved' | 'error'; text: string } | null>(null)

  const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

  async function load(): Promise<void> {
    loadState = { kind: 'loading' }
    try {
      const [loadedPresets, settings] = await Promise.all([api.listPresets(), api.getOrchestrationSettings()])
      presets = loadedPresets
      assigned = settings.presets
      loadState = { kind: 'ready' }
    } catch (error) {
      loadState = { kind: 'error', message: messageOf(error) }
    }
  }

  async function assign(slot: OrchestrationPresetSlot, presetId: string): Promise<void> {
    if (isSaving) return
    const previous = assigned
    const next: OrchestrationPresetSettings = { ...assigned }
    if (presetId === '') delete next[slot]
    else next[slot] = presetId
    // 保存に失敗したら選択を戻す。画面と保存内容がずれたまま気づけなくなるのを避ける
    assigned = next
    isSaving = true
    saveMessage = null
    try {
      assigned = (await api.updateOrchestrationSettings({ presets: next })).presets
      saveMessage = { kind: 'saved', text: '保存しました' }
    } catch (error) {
      assigned = previous
      saveMessage = { kind: 'error', text: `保存できませんでした: ${messageOf(error)}` }
    } finally {
      isSaving = false
    }
  }

  const isMissingPreset = (presetId: string | undefined) =>
    presetId !== undefined && !presets.some((preset) => preset.id === presetId)

  onMount(load)
</script>

<section aria-labelledby="orchestration-heading" data-testid="orchestration-section">
  <h3 id="orchestration-heading">役割ごとのプリセット</h3>
  <p class="hint">親子タスクで、役割ごとに起動するエージェントを選びます。モデルはプリセットの引数（<code class="inline">--model</code>）で切り替えます。</p>

  {#if loadState.kind === 'loading'}
    <p class="empty" role="status" data-testid="orchestration-loading">読み込み中…</p>
  {:else if loadState.kind === 'error'}
    <p class="error" role="alert" data-testid="orchestration-error">
      設定を取得できませんでした: {loadState.message}
      <button type="button" onclick={() => void load()}>再試行</button>
    </p>
  {:else if presets.length === 0}
    <p class="empty" data-testid="orchestration-no-presets">先に「エージェントのプリセット」を追加してください。</p>
  {:else}
    <ul aria-label="役割ごとのプリセット">
      {#each ORCHESTRATION_PRESET_SLOTS as slot (slot)}
        {@const label = SLOT_LABELS[slot]}
        {@const current = assigned[slot]}
        <li data-slot={slot}>
          <label for="orchestration-{slot}">
            <span class="name">{label.name}</span>
            <span class="slot-note">{label.description}</span>
          </label>
          <span class="recommend" title="推奨のモデル系統">推奨 {FAMILY_LABELS[RECOMMENDED_MODEL_FAMILIES[slot]]}</span>
          <select
            id="orchestration-{slot}"
            value={current ?? ''}
            disabled={isSaving}
            onchange={(event) => void assign(slot, event.currentTarget.value)}
          >
            <option value="">未選択（起動しない）</option>
            {#if current !== undefined && isMissingPreset(current)}
              <option value={current}>（削除済みのプリセット）</option>
            {/if}
            {#each presets as preset (preset.id)}
              <option value={preset.id}>{preset.name}</option>
            {/each}
          </select>
          {#if current === undefined}
            <span class="unset" data-testid="unset-{slot}">未選択のため、この役割は起動しません</span>
          {:else if isMissingPreset(current)}
            <span class="unset" data-testid="missing-{slot}">プリセットが見つかりません。選び直してください</span>
          {/if}
        </li>
      {/each}
    </ul>
    <p class="status" role="status" class:error={saveMessage?.kind === 'error'}>
      {saveMessage?.text ?? ''}
    </p>
  {/if}
</section>

<style>
  .inline {
    flex: none;
  }

  label {
    display: flex;
    flex-direction: column;
    flex: 1 1 8rem;
    min-width: 0;
  }

  .slot-note {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .recommend {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    white-space: nowrap;
  }

  select {
    flex: 1 1 12rem;
    min-width: 0;
    min-height: 2rem;
    padding: var(--space-1) var(--space-2);
    color: var(--color-text);
    background: var(--color-bg);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
  }

  select:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  /* 未選択の役割は親が起動できない。気づけるよう警告色で出す */
  .unset {
    flex: 1 0 100%;
    font-size: var(--font-size-xs);
    color: var(--color-warning);
  }

  .status {
    min-height: 1.25rem;
    margin: 0;
    font-size: var(--font-size-sm);
    color: var(--color-success);
  }

  .status.error {
    margin: 0;
    padding: 0;
    background: transparent;
    color: var(--color-danger);
  }
</style>

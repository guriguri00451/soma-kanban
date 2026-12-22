<script lang="ts">
  import {
    ORCHESTRATION_PRESET_SLOTS,
    RECOMMENDED_MODEL_FAMILIES,
    isValidModelName,
    supportsModelOverride,
    type AgentPreset,
    type OrchestrationModelSettings,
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
  const FAMILY_LABELS = { sonnet: 'Sonnet', opus: 'Opus', haiku: 'Haiku' } as const
  /** エイリアス名で渡す。具体的なバージョンは claude 側が最新に解決する */
  const MODEL_ALIASES = ['sonnet', 'opus', 'haiku'] as const
  const CUSTOM_OPTION = '__custom__'

  type LoadState = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready' }

  let loadState = $state<LoadState>({ kind: 'loading' })
  let presets = $state<AgentPreset[]>([])
  let assigned = $state<OrchestrationPresetSettings>({})
  let models = $state<OrchestrationModelSettings>({})
  /** 「その他（入力）」を選んでいる枠と入力中の文字。保存済みの値がエイリアス以外のときも開く */
  let customDrafts = $state<Partial<Record<OrchestrationPresetSlot, string>>>({})
  let customErrors = $state<Partial<Record<OrchestrationPresetSlot, string>>>({})
  let isSaving = $state(false)
  let saveMessage = $state<{ kind: 'saved' | 'error'; text: string } | null>(null)

  const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

  async function load(): Promise<void> {
    loadState = { kind: 'loading' }
    try {
      const [loadedPresets, settings] = await Promise.all([api.listPresets(), api.getOrchestrationSettings()])
      presets = loadedPresets
      assigned = settings.presets
      models = settings.models ?? {}
      loadState = { kind: 'ready' }
    } catch (error) {
      loadState = { kind: 'error', message: messageOf(error) }
    }
  }

  async function save(nextPresets: OrchestrationPresetSettings, nextModels: OrchestrationModelSettings): Promise<boolean> {
    if (isSaving) return false
    const previous = { presets: assigned, models }
    // 保存に失敗したら選択を戻す。画面と保存内容がずれたまま気づけなくなるのを避ける
    assigned = nextPresets
    models = nextModels
    isSaving = true
    saveMessage = null
    try {
      const saved = await api.updateOrchestrationSettings({ presets: nextPresets, models: nextModels })
      assigned = saved.presets
      models = saved.models ?? {}
      saveMessage = { kind: 'saved', text: '保存しました' }
      return true
    } catch (error) {
      assigned = previous.presets
      models = previous.models
      saveMessage = { kind: 'error', text: `保存できませんでした: ${messageOf(error)}` }
      return false
    } finally {
      isSaving = false
    }
  }

  async function assign(slot: OrchestrationPresetSlot, presetId: string): Promise<void> {
    const next: OrchestrationPresetSettings = { ...assigned }
    if (presetId === '') delete next[slot]
    else next[slot] = presetId
    await save(next, models)
  }

  async function chooseModel(slot: OrchestrationPresetSlot, value: string): Promise<void> {
    customErrors = { ...customErrors, [slot]: undefined }
    if (value === CUSTOM_OPTION) {
      customDrafts = { ...customDrafts, [slot]: models[slot] ?? '' }
      return
    }
    customDrafts = { ...customDrafts, [slot]: undefined }
    await setModel(slot, value)
  }

  async function setModel(slot: OrchestrationPresetSlot, value: string): Promise<boolean> {
    const next: OrchestrationModelSettings = { ...models }
    if (value === '') delete next[slot]
    else next[slot] = value
    return save(assigned, next)
  }

  async function commitCustom(slot: OrchestrationPresetSlot, input: string): Promise<void> {
    const draft = input.trim()
    customDrafts = { ...customDrafts, [slot]: draft }
    if (draft === (models[slot] ?? '')) return
    if (draft !== '' && !isValidModelName(draft)) {
      customErrors = { ...customErrors, [slot]: '英数字と . _ : - だけ、64 文字まで（先頭は英数字）で入力してください' }
      return
    }
    customErrors = { ...customErrors, [slot]: undefined }
    const isSaved = await setModel(slot, draft)
    // エイリアスと同じ名前や空欄なら、入力欄を閉じてセレクトの表示に任せる
    if (isSaved && (draft === '' || isAlias(draft))) customDrafts = { ...customDrafts, [slot]: undefined }
  }

  const isMissingPreset = (presetId: string | undefined) =>
    presetId !== undefined && !presets.some((preset) => preset.id === presetId)

  const presetOf = (presetId: string | undefined) => presets.find((preset) => preset.id === presetId)

  /** モデル指定は claude のプリセットにだけ効く。それ以外は書式が未確認なので触らせない */
  const canChooseModel = (slot: OrchestrationPresetSlot) => {
    const preset = presetOf(assigned[slot])
    return preset !== undefined && supportsModelOverride(preset.command)
  }

  const isAlias = (model: string | undefined) => (MODEL_ALIASES as readonly string[]).includes(model ?? '')

  const isCustomOpen = (slot: OrchestrationPresetSlot) =>
    customDrafts[slot] !== undefined || (models[slot] !== undefined && !isAlias(models[slot]))

  const modelSelectValue = (slot: OrchestrationPresetSlot) =>
    isCustomOpen(slot) ? CUSTOM_OPTION : (models[slot] ?? '')

  onMount(load)
</script>

<section aria-labelledby="orchestration-heading" data-testid="orchestration-section">
  <h3 id="orchestration-heading">役割ごとのプリセットとモデル</h3>
  <p class="hint">親子タスクで、役割ごとに起動するエージェントとモデルを選びます。モデルの指定は Claude Code のプリセットだけに効き、プリセットの引数にある <code class="inline">--model</code> より優先されます。</p>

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
    <ul aria-label="役割ごとのプリセットとモデル">
      {#each ORCHESTRATION_PRESET_SLOTS as slot (slot)}
        {@const label = SLOT_LABELS[slot]}
        {@const current = assigned[slot]}
        {@const recommended = RECOMMENDED_MODEL_FAMILIES[slot]}
        <li class="slot" data-slot={slot}>
          <label class="head" for="orchestration-{slot}">
            <span class="name">{label.name}</span>
            <span class="slot-note">{label.description}</span>
            <span class="recommend" title="推奨のモデル系統">推奨 {FAMILY_LABELS[recommended]}</span>
          </label>
          <div class="field">
            <span class="caption" aria-hidden="true">プリセット</span>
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
          </div>
          <div class="field">
            <span class="caption" aria-hidden="true">モデル</span>
            <select
              id="orchestration-model-{slot}"
              aria-label="{label.name}のモデル"
              value={modelSelectValue(slot)}
              disabled={isSaving || !canChooseModel(slot)}
              onchange={(event) => void chooseModel(slot, event.currentTarget.value)}
            >
              <option value="">指定なし</option>
              {#each MODEL_ALIASES as alias (alias)}
                <option value={alias}>{FAMILY_LABELS[alias]}{alias === recommended ? '（推奨）' : ''}</option>
              {/each}
              <option value={CUSTOM_OPTION}>その他（入力）</option>
            </select>
            {#if isCustomOpen(slot) && canChooseModel(slot)}
              <input
                type="text"
                class="custom-model"
                aria-label="{label.name}のモデル名"
                placeholder="例: claude-opus-5-5"
                maxlength="64"
                autocomplete="off"
                spellcheck="false"
                disabled={isSaving}
                value={customDrafts[slot] ?? models[slot] ?? ''}
                oninput={(event) => { customDrafts = { ...customDrafts, [slot]: event.currentTarget.value } }}
                onchange={(event) => void commitCustom(slot, event.currentTarget.value)}
              />
            {/if}
          </div>
          {#if customErrors[slot]}
            <span class="unset" role="alert" data-testid="model-error-{slot}">{customErrors[slot]}</span>
          {/if}
          {#if current === undefined}
            <span class="unset" data-testid="unset-{slot}">未選択のため、この役割は起動しません</span>
          {:else if isMissingPreset(current)}
            <span class="unset" data-testid="missing-{slot}">プリセットが見つかりません。選び直してください</span>
          {:else if !canChooseModel(slot)}
            <span class="muted-note" data-testid="model-unsupported-{slot}">このエージェントはモデル指定に未対応です</span>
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

  /* 親ダイアログの `.body li`（flex）と同じ詳細度で負けるため、section を足して上書きする。
     ラベル列を固定幅にして、プリセットとモデルのセレクトを全行で同じ位置・幅にそろえる。狭い画面では 1 列に折り返す */
  section li.slot {
    display: grid;
    grid-template-columns: var(--orchestration-label-width) minmax(0, 1fr) minmax(0, 1fr);
    align-items: start;
    column-gap: var(--space-3);
    row-gap: var(--space-1);
    --orchestration-label-width: 9rem;
  }

  .head {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    min-width: 0;
  }

  .caption {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .slot-note {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .recommend {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  select,
  .custom-model {
    width: 100%;
    min-width: 0;
    min-height: 2rem;
    padding: var(--space-1) var(--space-2);
    color: var(--color-text);
    background: var(--color-bg);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
    box-sizing: border-box;
  }

  select:disabled {
    color: var(--color-text-muted);
  }

  select:focus-visible,
  .custom-model:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  /* 未選択の役割は親が起動できない。気づけるよう警告色で出す */
  .unset,
  .muted-note {
    grid-column: 1 / -1;
    font-size: var(--font-size-xs);
  }

  .unset {
    color: var(--color-warning);
  }

  .muted-note {
    color: var(--color-text-muted);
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

  @media (max-width: 40rem) {
    section li.slot {
      grid-template-columns: minmax(0, 1fr);
    }

    .head {
      flex-direction: row;
      flex-wrap: wrap;
      align-items: baseline;
      column-gap: var(--space-2);
    }
  }
</style>

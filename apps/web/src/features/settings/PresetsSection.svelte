<script lang="ts">
  import type { AgentPreset } from '@soma-kanban/shared'
  import { onMount } from 'svelte'
  import type { ApiClient } from '../../lib/api/client'
  import { loadDefaultPresetId, saveDefaultPresetId } from '../terminal/default-preset'
  import { argsToText, envToText, parseArgs, parseEnv } from './preset-format'

  interface Props {
    api: ApiClient
  }

  let { api }: Props = $props()

  /** null は閉じている、'new' は追加、それ以外は編集中のプリセット ID */
  let editingId = $state<string | 'new' | null>(null)
  let presets = $state<AgentPreset[]>([])
  let confirmingDeleteId = $state<string | null>(null)
  let isBusy = $state(false)
  let errorMessage = $state<string | null>(null)

  let defaultPresetId = $state<string | undefined>(loadDefaultPresetId())

  function toggleDefault(preset: AgentPreset): void {
    defaultPresetId = defaultPresetId === preset.id ? undefined : preset.id
    saveDefaultPresetId(defaultPresetId)
  }

  let name = $state('')
  let command = $state('')
  let argsText = $state('')
  let envText = $state('')
  let formErrors = $state<string[]>([])

  const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

  async function reload(): Promise<void> {
    try {
      presets = await api.listPresets()
    } catch (error) {
      errorMessage = messageOf(error)
    }
  }

  function openForm(preset?: AgentPreset): void {
    editingId = preset?.id ?? 'new'
    name = preset?.name ?? ''
    command = preset?.command ?? ''
    argsText = argsToText(preset?.args ?? [])
    envText = envToText(preset?.env ?? {})
    formErrors = []
    errorMessage = null
  }

  async function save(event: Event): Promise<void> {
    event.preventDefault()
    if (isBusy) return
    const errors: string[] = []
    const trimmedCommand = command.trim()
    if (trimmedCommand === '') errors.push('コマンドを入力してください')
    const env = parseEnv(envText)
    if (!env.ok) errors.push(...env.errors.map((error) => error.message))
    if (!env.ok || errors.length > 0) {
      formErrors = errors
      return
    }
    formErrors = []
    isBusy = true
    errorMessage = null
    const body = {
      name: name.trim() === '' ? trimmedCommand : name.trim(),
      command: trimmedCommand,
      args: parseArgs(argsText),
      env: env.env,
    }
    try {
      if (editingId === 'new') await api.createPreset(body)
      else if (editingId) await api.updatePreset(editingId, body)
      editingId = null
      await reload()
    } catch (error) {
      errorMessage = messageOf(error)
    } finally {
      isBusy = false
    }
  }

  async function remove(preset: AgentPreset): Promise<void> {
    if (isBusy) return
    isBusy = true
    errorMessage = null
    try {
      await api.deletePreset(preset.id)
      confirmingDeleteId = null
      if (editingId === preset.id) editingId = null
      await reload()
    } catch (error) {
      errorMessage = messageOf(error)
    } finally {
      isBusy = false
    }
  }

  onMount(reload)
</script>

<section aria-labelledby="presets-heading">
  <h3 id="presets-heading">エージェントのプリセット</h3>

  {#if presets.length === 0}
    <p class="empty">プリセットはまだありません。</p>
  {:else}
    <ul aria-label="プリセット一覧">
      {#each presets as preset (preset.id)}
        <li>
          <span class="name">{preset.name}</span>
          <button
            type="button"
            aria-pressed={defaultPresetId === preset.id}
            title="青ボタンを押したときに自動で起動するエージェント"
            aria-label="自動起動に設定: {preset.name}"
            onclick={() => toggleDefault(preset)}
          >{defaultPresetId === preset.id ? '★ 自動起動' : '☆ 自動起動'}</button>
          <code>{[preset.command, ...preset.args].join(' ')}</code>
          <span class="row-actions">
            <button type="button" aria-label="プリセットを編集: {preset.name}" onclick={() => openForm(preset)}>編集</button>
            {#if confirmingDeleteId === preset.id}
              <button type="button" class="danger" disabled={isBusy} aria-label="プリセットの削除を確定: {preset.name}" onclick={() => remove(preset)}>削除する</button>
              <button type="button" onclick={() => (confirmingDeleteId = null)}>やめる</button>
            {:else}
              <button type="button" aria-label="プリセットを削除: {preset.name}" onclick={() => (confirmingDeleteId = preset.id)}>削除</button>
            {/if}
          </span>
        </li>
      {/each}
    </ul>
  {/if}

  {#if editingId === null}
    <button type="button" onclick={() => openForm()}>＋ プリセットを追加</button>
  {:else}
    <form class="preset-form" onsubmit={save} aria-label={editingId === 'new' ? 'プリセットの追加' : 'プリセットの編集'}>
      <label>
        <span>名前</span>
        <input type="text" bind:value={name} autocomplete="off" />
      </label>
      <label>
        <span>コマンド <em>（必須）</em></span>
        <input type="text" bind:value={command} autocomplete="off" placeholder="claude" />
      </label>
      <label>
        <span>引数（1 行に 1 つ。クォートは不要）</span>
        <textarea bind:value={argsText} rows="3" spellcheck="false"></textarea>
      </label>
      <label>
        <span>環境変数（KEY=VALUE を 1 行ずつ）</span>
        <textarea bind:value={envText} rows="3" spellcheck="false"></textarea>
      </label>
      {#if formErrors.length > 0}
        <ul class="error" role="alert">
          {#each formErrors as message (message)}<li>{message}</li>{/each}
        </ul>
      {/if}
      <div class="buttons">
        <button type="button" onclick={() => (editingId = null)}>キャンセル</button>
        <button type="submit" class="primary" disabled={isBusy}>保存</button>
      </div>
    </form>
  {/if}

  {#if errorMessage}<p class="error" role="alert">{errorMessage}</p>{/if}
</section>

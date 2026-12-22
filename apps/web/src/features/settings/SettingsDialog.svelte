<script lang="ts">
  import type { ApiClient } from '../../lib/api/client'
  import type { Stores } from '../../lib/stores'
  import { modal } from '../board/modal'
  import GithubSection from './GithubSection.svelte'
  import AiSection from './AiSection.svelte'
  import NotifySettings from '../notify/NotifySettings.svelte'
  import OrchestrationSection from './OrchestrationSection.svelte'
  import PresetsSection from './PresetsSection.svelte'
  import ProjectsSection from './ProjectsSection.svelte'
  import ScanRootsSection from './ScanRootsSection.svelte'
  import ThemeSection from './ThemeSection.svelte'

  interface Props {
    api: ApiClient
    stores: Stores
    onClose: () => void
  }

  let { api, stores, onClose }: Props = $props()
</script>

<div class="backdrop" role="presentation">
  <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title" use:modal={{ onClose }}>
    <header>
      <h2 id="settings-title">設定</h2>
      <button type="button" aria-label="設定を閉じる" onclick={onClose}>×</button>
    </header>

    <div class="body">
      <ScanRootsSection {api} {stores} />
      <ProjectsSection {api} {stores} />
      <PresetsSection {api} />
      <GithubSection {api} {stores} />
      <OrchestrationSection {api} />
      <AiSection {stores} />
      <NotifySettings />
      <ThemeSection />
    </div>
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    display: grid;
    place-items: center;
    background: var(--color-overlay);
    z-index: var(--z-modal);
  }

  .dialog {
    display: flex;
    flex-direction: column;
    width: min(var(--dialog-width-wide), calc(100vw - var(--space-5) * 2));
    max-height: calc(100vh - var(--space-5) * 2);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-md);
  }

  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: var(--space-4) var(--space-5);
    border-bottom: var(--border-width) solid var(--color-border);
  }

  h2 {
    margin: 0;
    font-size: var(--font-size-lg);
  }

  .body {
    display: flex;
    flex-direction: column;
    gap: var(--space-5);
    padding: var(--space-5);
    overflow-y: auto;
  }

  /* 3 つのセクションで共通の見た目。子コンポーネントの要素なので :global で当てる */
  .body :global(h3) {
    margin: 0 0 var(--space-2);
    font-size: var(--font-size-md);
  }

  .body :global(.hint),
  .body :global(.empty) {
    margin: 0 0 var(--space-2);
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
  }

  .body :global(ul) {
    margin: 0 0 var(--space-3);
    padding: 0;
    list-style: none;
  }

  .body :global(li) {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) 0;
    border-bottom: var(--border-width) solid var(--color-border);
    font-size: var(--font-size-sm);
  }

  .body :global(code) {
    flex: 1;
    min-width: 0;
    font-family: var(--font-mono);
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    overflow-wrap: anywhere;
  }

  .body :global(.name) {
    font-weight: var(--font-weight-medium);
  }

  .body :global(.badge) {
    padding: 0 var(--space-2);
    font-size: var(--font-size-xs);
    background: var(--color-surface-sunken);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-pill);
  }

  .body :global(form) {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    margin-bottom: var(--space-2);
  }

  .body :global(form.preset-form) {
    flex-direction: column;
    padding: var(--space-3);
    background: var(--color-surface-sunken);
    border-radius: var(--radius-md);
  }

  .body :global(form label) {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }

  .body :global(em) {
    font-style: normal;
    color: var(--color-danger);
  }

  .body :global(input[type='text']),
  .body :global(textarea) {
    flex: 1;
    min-width: 0;
    padding: var(--space-2);
    color: var(--color-text);
    background: var(--color-bg);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
  }

  .body :global(textarea) {
    font-family: var(--font-mono);
    resize: vertical;
  }

  .body :global(.buttons),
  .body :global(.row-actions) {
    display: flex;
    gap: var(--space-2);
    justify-content: flex-end;
  }

  .body :global(.error) {
    margin: 0 0 var(--space-2);
    padding: var(--space-2) var(--space-3);
    color: var(--color-danger);
    background: var(--color-danger-bg);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-sm);
    overflow-wrap: anywhere;
  }

  .body :global(ul.error li) {
    padding: 0;
    border: none;
  }

  button,
  .body :global(button) {
    padding: var(--space-1) var(--space-3);
    min-height: 2rem;
    color: var(--color-text);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
    cursor: pointer;
  }

  .body :global(button.primary) {
    color: var(--color-accent-text);
    background: var(--color-accent);
    border-color: var(--color-accent);
  }

  .body :global(button.danger) {
    color: var(--color-danger);
    border-color: var(--color-danger);
  }

  .body :global(button:disabled) {
    opacity: 0.6;
    cursor: progress;
  }

  button:focus-visible,
  .body :global(button:focus-visible),
  .body :global(input:focus-visible),
  .body :global(textarea:focus-visible) {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>

<script lang="ts">
  import { applyThemeMode, loadThemeMode, saveThemeMode, THEME_MODES, type ThemeMode } from './theme-mode'

  const LABELS: Record<ThemeMode, string> = { system: 'OS に合わせる', light: 'ライト', dark: 'ダーク', sfc: 'SFC RPG' }

  let mode = $state<ThemeMode>(loadThemeMode())

  function select(next: ThemeMode): void {
    mode = next
    saveThemeMode(next)
    applyThemeMode(next)
  }
</script>

<section>
  <h3>テーマ</h3>
  <div class="options" role="radiogroup" aria-label="テーマ">
    {#each THEME_MODES as option (option)}
      <label>
        <input type="radio" name="theme-mode" value={option} checked={mode === option} onchange={() => select(option)} />
        {LABELS[option]}
      </label>
    {/each}
  </div>
</section>

<style>
  .options {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-4);
    font-size: var(--font-size-sm);
  }

  label {
    display: flex;
    align-items: center;
    gap: var(--space-1);
  }
</style>

<script lang="ts">
  import { renderMarkdown } from './markdown'

  let { source }: { source: string } = $props()

  const html = $derived(renderMarkdown(source))
</script>

<!-- renderMarkdown がサニタイズ済みの HTML を返す -->
<div class="markdown">{@html html}</div>

<style>
  .markdown {
    overflow-wrap: anywhere;
    line-height: 1.6;
  }

  .markdown > :global(:first-child) {
    margin-top: 0;
  }

  .markdown > :global(:last-child) {
    margin-bottom: 0;
  }

  .markdown :global(:is(h1, h2, h3, h4, h5, h6)) {
    margin: var(--space-4) 0 var(--space-2);
    line-height: var(--line-height-tight);
  }

  .markdown :global(h1) {
    font-size: var(--font-size-lg);
  }

  .markdown :global(h2) {
    padding-bottom: var(--space-1);
    border-bottom: var(--border-width) solid var(--color-border);
    font-size: var(--font-size-md);
  }

  .markdown :global(:is(h3, h4, h5, h6)) {
    font-size: var(--font-size-md);
  }

  .markdown :global(:is(p, ul, ol, pre, blockquote, table)) {
    margin: 0 0 var(--space-3);
  }

  .markdown :global(:is(ul, ol)) {
    padding-left: var(--space-5);
  }

  .markdown :global(li > :is(ul, ol)) {
    margin-bottom: 0;
  }

  .markdown :global(a) {
    color: var(--color-accent);
  }

  .markdown :global(code) {
    padding: 0 var(--space-1);
    background: var(--color-surface-sunken);
    border-radius: var(--radius-sm);
    font-family: var(--font-mono);
    font-size: 0.9em;
  }

  .markdown :global(pre) {
    padding: var(--space-2) var(--space-3);
    overflow-x: auto;
    background: var(--color-surface-sunken);
    border-radius: var(--radius-sm);
  }

  .markdown :global(pre code) {
    padding: 0;
    background: none;
  }

  .markdown :global(blockquote) {
    padding-left: var(--space-3);
    color: var(--color-text-muted);
    border-left: var(--border-width) solid var(--color-border);
  }

  .markdown :global(table) {
    border-collapse: collapse;
  }

  .markdown :global(:is(th, td)) {
    padding: var(--space-1) var(--space-2);
    border: var(--border-width) solid var(--color-border);
  }

  .markdown :global(hr) {
    border: none;
    border-top: var(--border-width) solid var(--color-border);
  }
</style>

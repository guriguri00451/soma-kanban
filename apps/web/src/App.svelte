<script lang="ts">
  // script ブロックが無いと svelte-check が .svelte を型解決できないため、空でも置いておく
</script>

<main>
  <h1>soma-kanban</h1>
</main>

<style>
  main {
    padding: var(--space-6);
  }

  h1 {
    margin: 0;
    font-family: var(--font-sans);
    font-size: var(--font-size-xl);
    color: var(--color-text);
  }
</style>

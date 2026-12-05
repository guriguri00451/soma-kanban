<script lang="ts">
  import type { ChatSlotProps } from './pane-props'

  // N-013 が相談 AI に差し替える
  let _props: ChatSlotProps = $props()
</script>

<p class="placeholder" data-testid="chat-slot">相談 AI はここに入ります</p>

<style>
  .placeholder {
    margin: 0;
    padding: var(--space-4);
    color: var(--color-text-muted);
  }
</style>

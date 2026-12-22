<script lang="ts">
  import type { TaskBodyProps } from './body-props'
  import RunButton from './RunButton.svelte'

  let { task, stores, api }: TaskBodyProps = $props()
</script>

<RunButton taskId={task.id} {stores} {api} />

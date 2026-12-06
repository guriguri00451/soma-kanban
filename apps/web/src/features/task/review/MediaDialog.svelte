<script lang="ts">
  import type { Media } from '@soma-kanban/shared'
  import Annotator from '../../review/Annotator.svelte'
  import MediaViewer from '../../review/MediaViewer.svelte'
  import type { MediaUrlLoader } from '../../review/media-url.svelte'
  import type { AnnotationTarget } from '../../review/types'
  import { modal } from '../../board/modal'
  import type { ReworkDraft } from './rework-draft.svelte'

  interface Props {
    media: Media
    loader: MediaUrlLoader
    draft: ReworkDraft
    onClose: () => void
  }

  let { media, loader, draft, onClose }: Props = $props()

  let annotating = $state<AnnotationTarget | undefined>()

  // 書き込み中の Esc で閉じると、描いた内容が消える
  function closeUnlessAnnotating(): void {
    if (!annotating) onClose()
  }
</script>

<div class="backdrop" role="presentation">
  <div class="dialog" role="dialog" aria-modal="true" aria-label="成果物の拡大表示" use:modal={{ onClose: closeUnlessAnnotating }}>
    <button type="button" class="task-button close" disabled={!!annotating} onclick={onClose}>閉じる</button>
    <div class="content">
      {#if annotating}
        {@const target = annotating}
        <Annotator
          {target}
          saver={{
            label: '差し戻しに添付',
            save: async (png, strokes) => {
              draft.attach({ mediaId: target.mediaId, frameMs: target.frameMs, png, strokes })
              onClose()
            },
          }}
          onClose={() => (annotating = undefined)}
        />
      {:else}
        <MediaViewer {media} {loader} onAnnotate={(target) => (annotating = target)} />
      {/if}
    </div>
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
    display: flex;
    padding: var(--space-5);
    background: var(--color-overlay);
  }

  .dialog {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
    min-height: 0;
    padding: var(--space-4);
    background: var(--color-surface);
    border-radius: var(--radius-lg);
  }

  .close {
    align-self: flex-end;
  }

  .content {
    flex: 1;
    min-height: 0;
  }
</style>

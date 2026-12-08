import type { PendingAttachment } from '../../../lib/stores/attachments.svelte'

/** テスト用。`bind:files` の受け手として、子が書き換えた値を読み返せるようにする */
export function createFilesBox() {
  let files = $state<PendingAttachment[]>([])
  return {
    get files() {
      return files
    },
    set files(next: PendingAttachment[]) {
      files = next
    },
  }
}

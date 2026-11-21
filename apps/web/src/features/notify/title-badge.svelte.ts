/**
 * 未読があるとき document.title を `(n) <元のタイトル>` にする。
 * $effect を使うので .svelte.ts に分けてある。戻り値で止めると元のタイトルに戻す
 */
export function startTitleBadge(getUnreadCount: () => number): () => void {
  const originalTitle = document.title
  const stop = $effect.root(() => {
    $effect(() => {
      const count = getUnreadCount()
      document.title = count > 0 ? `(${count}) ${originalTitle}` : originalTitle
    })
  })
  return () => {
    stop()
    document.title = originalTitle
  }
}

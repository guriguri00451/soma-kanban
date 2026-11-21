const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

export interface ModalOptions {
  onClose: () => void
}

/**
 * モーダル用の action。フォーカスをダイアログ内に閉じ込め、Esc で閉じ、
 * 閉じたら開く前にフォーカスのあった要素へ戻す。
 * `data-autofocus` を付けた要素があれば最初のフォーカス先にする。
 */
export function modal(node: HTMLElement, options: ModalOptions) {
  let current = options
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null

  const focusables = () => Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE))

  const initial = node.querySelector<HTMLElement>('[data-autofocus]') ?? focusables()[0] ?? node
  if (initial === node && !node.hasAttribute('tabindex')) node.tabIndex = -1
  initial.focus()

  function onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      current.onClose()
      return
    }
    if (event.key !== 'Tab') return
    const items = focusables()
    if (items.length === 0) {
      event.preventDefault()
      return
    }
    const first = items[0]
    const last = items[items.length - 1]
    if (!first || !last) return
    const active = document.activeElement
    if (event.shiftKey && (active === first || !node.contains(active))) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && (active === last || !node.contains(active))) {
      event.preventDefault()
      first.focus()
    }
  }

  node.addEventListener('keydown', onKeydown)
  return {
    update(next: ModalOptions) {
      current = next
    },
    destroy() {
      node.removeEventListener('keydown', onKeydown)
      // 開いた元の要素が消えていたら（再描画など）戻せないので何もしない
      if (opener?.isConnected) opener.focus()
    },
  }
}

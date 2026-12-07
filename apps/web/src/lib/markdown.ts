import DOMPurify from 'dompurify'
import { marked } from 'marked'

// プロンプトは AI や Issue 本文から入ってくるので、生 HTML をそのまま描かずに必ずサニタイズする
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  // リンクで画面ごと遷移するとタスクの状態（ターミナル等）を失うので別タブで開く
  if (node.tagName === 'A' && node.hasAttribute('href')) {
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noopener noreferrer')
  }
})

export function renderMarkdown(source: string): string {
  // breaks: プロンプトは改行をそのまま段落内の改行として書かれることが多い
  const html = marked.parse(source, { async: false, gfm: true, breaks: true })
  return DOMPurify.sanitize(html)
}

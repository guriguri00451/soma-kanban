import { describe, expect, it } from 'vitest'
import { renderMarkdown } from './markdown'

describe('renderMarkdown', () => {
  it('renders GFM tables', () => {
    expect(renderMarkdown('| a |\n| - |\n| 1 |')).toContain('<td>1</td>')
  })

  it('keeps single newlines as line breaks', () => {
    expect(renderMarkdown('one\ntwo')).toContain('one<br>two')
  })

  it('strips script tags from raw html', () => {
    expect(renderMarkdown('<script>alert(1)</script>hi')).not.toContain('<script')
  })

  it('strips javascript: links', () => {
    expect(renderMarkdown('[x](javascript:alert(1))')).not.toContain('javascript:')
  })

  it('opens links in a new tab', () => {
    expect(renderMarkdown('[x](https://example.com)')).toContain('target="_blank"')
  })
})

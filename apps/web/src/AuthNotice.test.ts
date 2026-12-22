import { afterEach, describe, expect, it } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import AuthNotice from './AuthNotice.svelte'
import { createAuthSession, SESSION_TOKEN_STORAGE_KEY } from './lib/api/auth.svelte'

const OLD_TOKEN = 'a'.repeat(64)
let notice: ReturnType<typeof mount> | undefined

afterEach(() => {
  if (notice) unmount(notice)
  notice = undefined
  document.body.innerHTML = ''
})

describe('AuthNotice overlay', () => {
  it('appears over the mounted app only after the session becomes unauthenticated', async () => {
    const stored = new Map([[SESSION_TOKEN_STORAGE_KEY, OLD_TOKEN]])
    const auth = createAuthSession({
      storage: {
        getItem: (key) => stored.get(key) ?? null,
        setItem: (key, value) => void stored.set(key, value),
        removeItem: (key) => void stored.delete(key),
      },
      location: { hash: '', pathname: '/', search: '' },
      history: { replaceState: () => {} },
      isDev: true,
      eventTarget: { addEventListener: () => {} },
      onRecovered: () => {},
    })
    await auth.init()
    notice = mount(AuthNotice, { target: document.body, props: { session: auth } })
    flushSync()
    expect(document.body.querySelector('[role="alert"]')).toBeNull()

    auth.handleUnauthorized(OLD_TOKEN)
    flushSync()

    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('開発サーバが新しく起動しました')
  })
})

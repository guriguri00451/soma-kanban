import { mount } from 'svelte'
import './styles/tokens.css'
import App from './App.svelte'

async function bootstrap(): Promise<void> {
  // import.meta.env.DEV の分岐の中だけで動的 import するので、本番ビルドにはモックが入らない
  if (import.meta.env.DEV && new URLSearchParams(location.search).has('mock')) {
    const { installMockApi } = await import('./dev/mock-api')
    installMockApi()
    if (new URLSearchParams(location.search).get('panel') === 'terminal') {
      const { default: TerminalHarness } = await import('./features/terminal/TerminalHarness.svelte')
      mount(TerminalHarness, { target: document.getElementById('app')! })
      return
    }
  }
  mount(App, { target: document.getElementById('app')! })
}

void bootstrap()

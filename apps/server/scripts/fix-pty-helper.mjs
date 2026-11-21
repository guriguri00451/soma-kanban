// node-pty の prebuild は tarball 展開の都合で spawn-helper の実行ビットが落ちることがあり、
// その場合 posix_spawnp failed で PTY が起動できない。
import { chmodSync, existsSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)

let packageRoot
try {
  packageRoot = path.dirname(require.resolve('node-pty/package.json'))
} catch {
  process.exit(0)
}

const prebuilds = path.join(packageRoot, 'prebuilds')
if (existsSync(prebuilds)) {
  for (const dir of readdirSync(prebuilds)) {
    const helper = path.join(prebuilds, dir, 'spawn-helper')
    if (existsSync(helper)) chmodSync(helper, 0o755)
  }
}

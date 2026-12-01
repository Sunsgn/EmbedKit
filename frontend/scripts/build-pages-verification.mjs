import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const buildDirectory = mkdtempSync(join(tmpdir(), 'embedkit-pages-build-'))

function run(argv, extraEnv = {}) {
  const result = spawnSync(process.execPath, argv, {
    cwd: root,
    env: { ...process.env, ...extraEnv },
    encoding: 'utf8',
  })
  process.stdout.write(result.stdout ?? '')
  process.stderr.write(result.stderr ?? result.error?.message ?? '')
  if (result.status !== 0) process.exitCode = result.status ?? 1
  return result.status === 0
}

try {
  const built = run(['node_modules/vite/bin/vite.js', 'build', '--outDir', buildDirectory])
  if (built) {
    run(['scripts/verify-pages-build.mjs'], { EMBEDKIT_PAGES_BUILD_DIR: buildDirectory })
  }
} finally {
  rmSync(buildDirectory, { recursive: true, force: true })
}

import assert from 'node:assert/strict'
import test from 'node:test'
import viteConfig, { developmentHmrEnabled } from '../vite.config.ts'

test('local Vite runtime does not auto-reload long-running AI workspaces by default', () => {
  assert.equal(developmentHmrEnabled(undefined), false)
  assert.equal(developmentHmrEnabled('1'), true)
  assert.equal(viteConfig.server?.hmr, false)
})

import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createDirectoryBrowserService } from './directory-browser-service.js'

test('browses authorized nodes and converts only a selected node into a directory selection', async t => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-directory-browser-')); t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'firmware')); await mkdir(join(root, 'hardware'))
  const created = [], service = createDirectoryBrowserService({ getRoots: async () => [{ path: root, name: 'Temporary root' }], createSelection: (kind, path) => { created.push({ kind, path }); return { cancelled: false, kind, path, selectionId: 'selection-1' } } })
  const session = await service.start(); assert.equal(session.roots.length, 1); assert.equal(session.roots[0].displayPath, root)
  const listing = await service.list(session.roots[0].nodeId); assert.deepEqual(listing.directories.map(item => item.name), ['firmware', 'hardware'])
  const selected = await service.select(listing.directories[0].nodeId); assert.equal(selected.selectionId, 'selection-1'); assert.deepEqual(created, [{ kind: 'directory', path: join(root, 'firmware') }])
  assert.deepEqual(service.close(session.sessionId), { closed: true }); await assert.rejects(service.list(session.roots[0].nodeId), /missing or expired/)
})

test('bounds directory results without following non-directory entries', async t => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-directory-browser-limit-')); t.after(() => rm(root, { recursive: true, force: true }))
  for (const name of ['one', 'two', 'three']) await mkdir(join(root, name))
  const service = createDirectoryBrowserService({ getRoots: async () => [{ path: root }], createSelection: () => ({}), maxEntries: 2 })
  const session = await service.start(), listing = await service.list(session.roots[0].nodeId)
  assert.equal(listing.directories.length, 2); assert.equal(listing.truncated, true); assert.equal((await stat(root)).isDirectory(), true)
})

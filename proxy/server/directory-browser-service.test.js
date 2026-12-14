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

test('creates a validated child directory only beneath an issued node', async t => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-directory-browser-create-')); t.after(() => rm(root, { recursive: true, force: true }))
  const service = createDirectoryBrowserService({ getRoots: async () => [{ path: root }], createSelection: () => ({}) })
  const session = await service.start(), rootNode = session.roots[0]
  const created = await service.create(rootNode.nodeId, 'firmware-workspace')
  assert.equal(created.name, 'firmware-workspace'); assert.equal(created.parentNodeId, rootNode.nodeId)
  assert.equal((await stat(join(root, 'firmware-workspace'))).isDirectory(), true)
  assert.deepEqual((await service.list(rootNode.nodeId)).directories.map(item => item.name), ['firmware-workspace'])
  await assert.rejects(service.create(rootNode.nodeId, '../escape'), /unsupported path characters/)
  await assert.rejects(service.create(rootNode.nodeId, 'FIRMWARE-WORKSPACE'), /same portable name/)
  await assert.rejects(service.create(rootNode.nodeId, 'CON'), /reserved by the operating system/)
})

test('opens a verified project binding as the initial directory and rejects stale bindings', async t => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-directory-browser-binding-')); t.after(() => rm(root, { recursive: true, force: true }))
  const project = join(root, 'firmware'); await mkdir(project)
  const service = createDirectoryBrowserService({ getRoots: async () => [{ path: root }], createSelection: (kind, path) => ({ kind, path }), resolveInitialBinding: async id => {
    if (id !== 'valid-binding') throw new Error('Project binding is unavailable')
    return { path: project }
  } })
  const session = await service.start('valid-binding')
  assert.equal(session.initialNode.displayPath, project)
  assert.equal((await service.list(session.initialNode.nodeId)).current.displayPath, project)
  assert.equal((await service.select(session.initialNode.nodeId)).path, project)
  await assert.rejects(service.start('stale-binding'), /Project binding is unavailable/)
})

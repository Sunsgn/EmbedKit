import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createProjectDirectoryService, normalizeProjectDirectoryName } from './project-directory-service.js'

test('creates one empty project root beneath an authorized parent', async t => {
  const parent = await mkdtemp(join(tmpdir(), 'embedkit-project-create-'))
  t.after(() => rm(parent, { recursive: true, force: true }))
  const service = createProjectDirectoryService({ getSelection: id => { assert.equal(id, 'parent-1'); return { kind: 'directory', path: parent } } })
  const result = await service.create({ parentSelectionId: 'parent-1', name: 'motor-controller' })
  assert.equal(result.name, 'motor-controller')
  assert.deepEqual(await readdir(result.path), [])
  assert.equal((await readdir(parent)).length, 1)
})

test('rejects traversal, reserved names and portable case collisions', async t => {
  const parent = await mkdtemp(join(tmpdir(), 'embedkit-project-create-'))
  t.after(() => rm(parent, { recursive: true, force: true }))
  await mkdir(join(parent, 'Existing'))
  const service = createProjectDirectoryService({ getSelection: () => ({ kind: 'directory', path: parent }) })
  await assert.rejects(service.create({ parentSelectionId: 'parent', name: '../escape' }), /unsupported path/)
  await assert.rejects(service.create({ parentSelectionId: 'parent', name: 'CON' }), /reserved/)
  await assert.rejects(service.create({ parentSelectionId: 'parent', name: 'existing' }), /same portable name/)
  assert.deepEqual((await readdir(parent)).sort(), ['Existing'])
})

test('rollback removes only the unchanged empty directory', async t => {
  const parent = await mkdtemp(join(tmpdir(), 'embedkit-project-create-'))
  t.after(() => rm(parent, { recursive: true, force: true }))
  const service = createProjectDirectoryService({ getSelection: () => ({ kind: 'directory', path: parent }) })
  const empty = await service.create({ parentSelectionId: 'parent', name: 'empty' })
  assert.deepEqual(await service.rollback(empty.operationId), { rolledBack: true })
  const used = await service.create({ parentSelectionId: 'parent', name: 'used' })
  await writeFile(join(used.path, 'user.txt'), 'keep')
  await assert.rejects(service.rollback(used.operationId), /no longer empty/)
  assert.deepEqual(await readdir(used.path), ['user.txt'])
})

test('normalizes harmless surrounding whitespace without allowing empty names', () => {
  assert.equal(normalizeProjectDirectoryName('  demo  '), 'demo')
  assert.throws(() => normalizeProjectDirectoryName('   '), /1 to 80/)
})

test('bounds pending rollback records instead of evicting recoverability', async t => {
  const parent = await mkdtemp(join(tmpdir(), 'embedkit-project-create-'))
  t.after(() => rm(parent, { recursive: true, force: true }))
  const service = createProjectDirectoryService({ getSelection: () => ({ kind: 'directory', path: parent }), maxOperations: 1 })
  await service.create({ parentSelectionId: 'parent', name: 'first' })
  await assert.rejects(service.create({ parentSelectionId: 'parent', name: 'second' }), /Too many project creation operations/)
  assert.deepEqual(await readdir(parent), ['first'])
})

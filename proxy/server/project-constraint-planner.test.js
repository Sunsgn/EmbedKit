import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createProjectConstraintAdapterRegistry } from './project-constraint-adapters.js'
import { PROJECT_CONSTRAINT_ROUTE } from './project-constraint-entry.js'
import { createProjectConstraintAuditor } from './project-constraint-auditor.js'
import { createProjectConstraintPlanner } from './project-constraint-planner.js'

const hash = value => createHash('sha256').update(value).digest('hex')

async function writeTree(root, files) {
  for (const [path, content] of files) {
    const target = join(root, ...path.split('/'))
    await mkdir(join(target, '..'), { recursive: true })
    await writeFile(target, content)
  }
}

async function snapshot(root) {
  const records = new Array()
  async function visit(directory, prefix = '') {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) { records.push(`${path}:directory`); await visit(join(directory, entry.name), path) }
      else records.push(`${path}:file:${hash(await readFile(join(directory, entry.name)))}`)
    }
  }
  await visit(root); return records.sort()
}

async function fixture(t, options = {}) {
  const base = await mkdtemp(join(tmpdir(), 'embedkit-constraint-plan-')), source = join(base, 'source'), project = join(base, 'project')
  t.after(() => rm(base, { recursive: true, force: true })); await mkdir(source); await mkdir(project)
  const sourceFiles = new Map([
    ['AGENTS.md', Buffer.from(`${PROJECT_CONSTRAINT_ROUTE}\n`)],
    ['.ai-engineering/RULES_INDEX.md', Buffer.from('# Rules\n')],
    ['.ai-engineering/rules/base.md', Buffer.from('# Base\n')],
  ])
  await writeTree(source, sourceFiles)
  const rows = [...sourceFiles].sort(([left], [right]) => left.localeCompare(right)).map(([path, content]) => `| \`${path}\` | \`${hash(content)}\` |`).join('\n')
  await writeTree(source, new Map([['.ai-engineering/installation/PACKAGE_MANIFEST.md', Buffer.from(`# Manifest\n\n| Path | SHA-256 |\n|---|---|\n${rows}\n`)]]))
  let clock = Date.parse('2026-12-08T00:00:00.000Z')
  const getSelection = (id, kind) => { assert.equal(kind, 'directory'); if (id !== 'selected') throw new Error('missing selection'); return { path: project } }
  const auditor = createProjectConstraintAuditor({ sourceRoot: source, getSelection, now: () => clock, auditTtlMs: options.auditTtlMs ?? 20_000 })
  const adapterRegistry = createProjectConstraintAdapterRegistry()
  const planner = createProjectConstraintPlanner({ sourceRoot: source, getSelection, resolveAuditContext: auditor.resolveContext, adapterRegistry, now: () => clock, planTtlMs: options.planTtlMs ?? 10_000, maxActions: options.maxActions ?? 128, maxPreviewBytes: options.maxPreviewBytes ?? 1024 * 1024 })
  return { auditor, planner, adapterRegistry, project, advance: milliseconds => { clock += milliseconds } }
}

test('keeps the adapter ID compatible while targeting the merged rule file', async t => {
  const { adapterRegistry } = await fixture(t)
  const catalog = adapterRegistry.list()
  assert.equal(catalog.schema, 'embedkit.constraint-adapter-catalog')
  assert.equal(catalog.schemaVersion, 1)
  assert.equal(catalog.adapters[0].id, 'codex-project-instructions')
  assert.deepEqual(catalog.adapters[0].targetPaths, ['.ai/MERGED_CONSTRAINTS.md'])
  assert.equal(catalog.adapters[0].verification.status, 'tested')
  assert.throws(() => adapterRegistry.resolve(['unknown-client']), /Unsupported constraint adapter/)
})

test('creates a deterministic complete read-only plan without exposing project text or paths', async t => {
  const { auditor, planner, project } = await fixture(t)
  const original = '# Private project instruction\n'
  await writeFile(join(project, 'AGENTS.md'), original)
  const audit = await auditor.audit({ selectionId: 'selected' }), before = await snapshot(project)
  const first = await planner.create({ auditId: audit.auditId, adapterIds: ['codex-project-instructions'] })
  const second = await planner.create({ auditId: audit.auditId, adapterIds: ['codex-project-instructions'] })
  assert.equal(first.schema, 'embedkit.constraint-integration-plan')
  assert.equal(first.schemaVersion, 1)
  assert.equal(first.status, 'awaiting-approval')
  assert.equal(first.canApprove, true)
  assert.equal(first.summary.targets, 1)
  assert.equal(first.summary.actions, 1)
  assert.equal(first.planDigest, second.planDigest)
  assert.equal(first.actions.some(action => action.path.startsWith('.ai-engineering/')), false)
  assert.ok(first.actions.some(action => action.path === '.ai/MERGED_CONSTRAINTS.md' && action.operation === 'create'))
  assert.ok(first.actions.every(action => action.after.sha256 && action.preview.content.length > 0))
  const entry = first.actions.find(action => action.path === '.ai/MERGED_CONSTRAINTS.md')
  assert.equal(entry.preview.rendering, 'redacted-generated-target')
  assert.match(entry.preview.content, /AGENTS\.md/)
  assert.equal(JSON.stringify(first).includes('Private project instruction'), false)
  assert.equal(JSON.stringify(first).includes(project), false)
  assert.deepEqual(await snapshot(project), before)
  assert.deepEqual(planner.get(first.planId), first)
  assert.equal(Object.isFrozen(first), true)
})

test('does not let unrelated legacy package files block the merged-file plan', async t => {
  const { auditor, planner, project } = await fixture(t)
  await writeTree(project, new Map([['.ai-engineering/unowned.md', '# Unknown legacy rule\n']]))
  const audit = await auditor.audit({ selectionId: 'selected' })
  const plan = await planner.create({ auditId: audit.auditId, adapterIds: ['codex-project-instructions'] })
  assert.equal(plan.status, 'awaiting-approval')
  assert.equal(plan.canApprove, true)
  assert.equal(plan.actions.length, 1)
})

test('rejects stale sources, invalid adapters, limits, and expired plans', async t => {
  const changed = await fixture(t)
  const changedAudit = await changed.auditor.audit({ selectionId: 'selected' })
  await writeFile(join(changed.project, 'AGENTS.md'), '# Changed after audit\n')
  await assert.rejects(changed.planner.create({ auditId: changedAudit.auditId, adapterIds: ['codex-project-instructions'] }), error => error.code === 'PROJECT_CHANGED_AFTER_AUDIT')
  await assert.rejects(changed.planner.create({ auditId: changedAudit.auditId, adapterIds: ['unknown'] }), error => error.code === 'INVALID_ADAPTER_SELECTION')

  const limited = await fixture(t, { maxPreviewBytes: 10 })
  const limitedAudit = await limited.auditor.audit({ selectionId: 'selected' })
  await assert.rejects(limited.planner.create({ auditId: limitedAudit.auditId, adapterIds: ['codex-project-instructions'] }), error => error.code === 'PLAN_PREVIEW_LIMIT' && error.status === 413)

  const expiring = await fixture(t, { planTtlMs: 10, auditTtlMs: 20 })
  const audit = await expiring.auditor.audit({ selectionId: 'selected' })
  const plan = await expiring.planner.create({ auditId: audit.auditId, adapterIds: ['codex-project-instructions'] })
  expiring.advance(11)
  assert.throws(() => expiring.planner.get(plan.planId), error => error.code === 'PLAN_NOT_FOUND' && error.status === 404)
})

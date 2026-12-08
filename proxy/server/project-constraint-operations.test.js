import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createProjectConstraintAdapterRegistry } from './project-constraint-adapters.js'
import { PROJECT_CONSTRAINT_ROUTE } from './project-constraint-entry.js'
import { createProjectConstraintAuditor } from './project-constraint-auditor.js'
import { createProjectConstraintOperationService } from './project-constraint-operations.js'
import { createProjectConstraintPlanner } from './project-constraint-planner.js'

const hash = value => createHash('sha256').update(value).digest('hex')
async function writeTree(root, entries) { for (const [path, content] of entries) { const target = join(root, ...path.split('/')); await mkdir(join(target, '..'), { recursive: true }); await writeFile(target, content) } }

async function fixture(t, operationOptions = {}) {
  const base = await mkdtemp(join(tmpdir(), 'embedkit-constraint-operation-')), source = join(base, 'source'), project = join(base, 'project'), stateRoot = join(base, 'state')
  t.after(() => rm(base, { recursive: true, force: true })); await mkdir(source); await mkdir(project)
  const sources = new Map([
    ['AGENTS.md', Buffer.from(`${PROJECT_CONSTRAINT_ROUTE}\n`)],
    ['.ai-engineering/RULES_INDEX.md', Buffer.from('# Rules\n')],
    ['.ai-engineering/rules/base.md', Buffer.from('# Base\n')],
  ])
  await writeTree(source, sources)
  const rows = [...sources].sort(([left], [right]) => left.localeCompare(right)).map(([path, content]) => `| \`${path}\` | \`${hash(content)}\` |`).join('\n')
  await writeTree(source, new Map([['.ai-engineering/installation/PACKAGE_MANIFEST.md', Buffer.from(`# Manifest\n\n| Path | SHA-256 |\n|---|---|\n${rows}\n`)]]))
  let clock = Date.parse('2026-12-08T00:00:00.000Z')
  const getSelection = id => { if (id !== 'selected') throw new Error('missing selection'); return { path: project } }
  const auditor = createProjectConstraintAuditor({ sourceRoot: source, getSelection, now: () => clock, auditTtlMs: 60_000 })
  const planner = createProjectConstraintPlanner({ sourceRoot: source, getSelection, resolveAuditContext: auditor.resolveContext, adapterRegistry: createProjectConstraintAdapterRegistry(), now: () => clock, planTtlMs: 30_000 })
  const makeService = options => createProjectConstraintOperationService({ stateRoot, resolvePlanContext: planner.resolveContext, now: () => clock, ...operationOptions, ...options })
  return { auditor, planner, project, stateRoot, makeService, advance: value => { clock += value } }
}

async function approved(fixture, service) {
  const audit = await fixture.auditor.audit({ selectionId: 'selected' })
  const plan = await fixture.planner.create({ auditId: audit.auditId, adapterIds: ['codex-project-instructions'] })
  const approval = await service.approve(plan.planId, { planDigest: plan.planDigest })
  return { plan, approval }
}

test('binds approval to the immutable digest and persists an idempotent encrypted operation', async t => {
  const value = await fixture(t), service = value.makeService(); await service.ready()
  await writeFile(join(value.project, 'AGENTS.md'), '# Private instruction\n')
  const { plan, approval } = await approved(value, service)
  await assert.rejects(service.approve(plan.planId, { planDigest: '0'.repeat(64) }), error => error.code === 'PLAN_DIGEST_MISMATCH')
  const request = { planId: plan.planId, approvalId: approval.approvalId, idempotencyKey: 'operation-key-0001' }
  const operation = await service.start(request)
  assert.equal(operation.state, 'completed'); assert.equal(operation.result, 'PASS')
  assert.match(await readFile(join(value.project, 'AGENTS.md'), 'utf8'), /Private instruction[\s\S]*EMBEDKIT-AI-CONSTRAINTS:BEGIN/)
  assert.deepEqual(await service.start(request), operation)
  const recordText = await readFile(join(value.stateRoot, 'records', `${operation.operationId}.json`), 'utf8')
  assert.equal(recordText.includes('Private instruction'), false)
  const backupNames = await readdir(join(value.stateRoot, 'backups', operation.operationId))
  assert.ok(backupNames.length > 0)
  assert.equal((await readFile(join(value.stateRoot, 'backups', operation.operationId, backupNames[0]), 'utf8')).includes('Private instruction'), false)
})

test('rolls back with a three-way managed-block removal while preserving later project edits', async t => {
  const value = await fixture(t), service = value.makeService(); await service.ready()
  await writeFile(join(value.project, 'AGENTS.md'), '# Original project rule\n')
  const { plan, approval } = await approved(value, service)
  const operation = await service.start({ planId: plan.planId, approvalId: approval.approvalId, idempotencyKey: 'operation-key-0002' })
  const installed = await readFile(join(value.project, 'AGENTS.md'), 'utf8')
  await writeFile(join(value.project, 'AGENTS.md'), installed.replace('# Original project rule', '# User edit after integration'))
  const rolledBack = await service.rollback(operation.operationId)
  assert.equal(rolledBack.state, 'rolled-back')
  assert.equal(await readFile(join(value.project, 'AGENTS.md'), 'utf8'), '# User edit after integration\n')
  assert.deepEqual(await readdir(value.project), ['AGENTS.md'])
})

test('automatically restores every applied file when a write stage fails', async t => {
  let applied = 0
  const value = await fixture(t, { faultInjector: async stage => { if (stage === 'action-applied' && ++applied === 1) throw Object.assign(new Error('injected write failure'), { code: 'INJECTED_FAILURE' }) } })
  const service = value.makeService(); await service.ready(); await writeFile(join(value.project, 'AGENTS.md'), '# Existing\n')
  const { plan, approval } = await approved(value, service)
  await assert.rejects(service.start({ planId: plan.planId, approvalId: approval.approvalId, idempotencyKey: 'operation-key-0003' }), /injected write failure/)
  assert.equal(await readFile(join(value.project, 'AGENTS.md'), 'utf8'), '# Existing\n')
  assert.deepEqual(await readdir(value.project), ['AGENTS.md'])
})

test('recovers an interrupted persistent transaction on the next service start', async t => {
  let crashed = false
  const crash = async stage => { if (!crashed && stage === 'action-written') { crashed = true; throw Object.assign(new Error('simulated process termination'), { simulateCrash: true }) } }
  const value = await fixture(t, { faultInjector: crash }), first = value.makeService(); await first.ready()
  await writeFile(join(value.project, 'AGENTS.md'), '# Before crash\n')
  const { plan, approval } = await approved(value, first)
  await assert.rejects(first.start({ planId: plan.planId, approvalId: approval.approvalId, idempotencyKey: 'operation-key-0004' }), /simulated process termination/)
  const restarted = value.makeService({ faultInjector: async () => {}, isProcessAlive: () => false }); await restarted.ready()
  assert.equal(await readFile(join(value.project, 'AGENTS.md'), 'utf8'), '# Before crash\n')
  assert.deepEqual((await restarted.listRecovery()).records, new Array())
})

test('blocks before writing when encrypted backup material exceeds the configured limit', async t => {
  const value = await fixture(t, { maxBackupBytes: 1 }), service = value.makeService(); await service.ready()
  await writeFile(join(value.project, 'AGENTS.md'), '# Existing\n')
  const { plan, approval } = await approved(value, service)
  await assert.rejects(service.start({ planId: plan.planId, approvalId: approval.approvalId, idempotencyKey: 'operation-key-0005' }), error => error.code === 'BACKUP_SIZE_LIMIT' && error.status === 413)
  assert.equal(await readFile(join(value.project, 'AGENTS.md'), 'utf8'), '# Existing\n')
})

test('fails closed on damaged persistent recovery records without exposing their contents', async t => {
  const value = await fixture(t), damagedId = '11111111-1111-4111-8111-111111111111'
  await mkdir(join(value.stateRoot, 'records'), { recursive: true }); await writeFile(join(value.stateRoot, 'records', `${damagedId}.json`), '{damaged')
  const service = value.makeService(); await service.ready()
  assert.deepEqual((await service.listRecovery()).damagedRecords, [{ operationId: damagedId, code: 'RECOVERY_RECORD_DAMAGED' }])
  const { plan, approval } = await approved(value, service)
  await assert.rejects(service.start({ planId: plan.planId, approvalId: approval.approvalId, idempotencyKey: 'operation-key-0006' }), error => error.code === 'RECOVERY_RECORD_DAMAGED')
  assert.deepEqual(await readdir(value.project), new Array())
})

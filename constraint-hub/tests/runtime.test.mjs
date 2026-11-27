import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, compileKnowledgePackage } from '../compiler/index.mjs';
import { createConstraintMcpHandler } from '../mcp/handler.mjs';
import { ConstraintServiceError, createConstraintService } from '../runtime/constraint-service.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixtureSource = resolve(here, 'fixtures/source');
const manifestPath = resolve(here, '../manifest.json');

async function fixtureService(options = {}) {
  const compiled = await compileKnowledgePackage({ sourceDir: fixtureSource, manifestPath });
  let id = 0;
  return createConstraintService({
    manifest: options.manifest || compiled.manifest,
    knowledgeIndex: compiled.generated['knowledge-index.json'],
    ruleCards: compiled.generated['rule-cards.json'],
    createId: () => `session-${++id}`,
    ...options,
  });
}

test('routes core and software rules into a bounded complete task session', async () => {
  const service = await fixtureService();
  const result = service.beginTask({ task: 'Implement a UART driver with DMA', disciplines: ['software'], platform: 'bare-metal', budgetProfile: 'standard' });
  assert.equal(result.sessionId, 'session-1');
  assert.equal(result.coverageStatus, 'complete');
  assert.equal(result.constraintWorkflowStatus, 'plan-required');
  assert.deepEqual(result.mandatoryRuleIds, ['TEST-CORE-001']);
  assert.deepEqual(result.matchedRuleIds, ['TEST-CORE-001', 'TEST-SW-001']);
  assert.equal(result.ruleCards.length, 2);
  assert.ok(result.byteLength > 0);
  assert.equal(result.byteLength, Buffer.byteLength(canonicalJson(result)));
});

test('marks an unclassified unknown-platform task conditional and blocked', async () => {
  const service = await fixtureService();
  const result = service.beginTask({ task: '整理说明文字', platform: 'unknown', budgetProfile: 'economy' });
  assert.equal(result.coverageStatus, 'conditional');
  assert.equal(result.constraintWorkflowStatus, 'blocked');
  assert.deepEqual(result.unknownDisciplines, ['task-classification']);
});

test('returns rule details once and deduplicates unchanged details', async () => {
  const service = await fixtureService();
  const task = service.beginTask({ task: 'driver update', disciplines: ['software'], platform: 'rtos' });
  const first = service.getRuleDetails({ sessionId: task.sessionId, ruleIds: ['TEST-SW-001'] });
  const second = service.getRuleDetails({ sessionId: task.sessionId, ruleIds: ['TEST-SW-001'] });
  assert.equal(first.details.length, 1);
  assert.deepEqual(first.unchangedRuleIds, []);
  assert.equal(second.details.length, 0);
  assert.deepEqual(second.unchangedRuleIds, ['TEST-SW-001']);
});

test('rejects rule detail requests outside the task scope', async () => {
  const service = await fixtureService();
  const task = service.beginTask({ task: 'documentation cleanup', platform: 'bare-metal' });
  assert.throws(
    () => service.getRuleDetails({ sessionId: task.sessionId, ruleIds: ['TEST-SW-001'] }),
    error => error instanceof ConstraintServiceError && error.code === 'rule-out-of-scope',
  );
});

test('closes sessions and enforces the active session limit', async () => {
  const service = await fixtureService({ maxSessions: 1 });
  const task = service.beginTask({ task: 'driver update', disciplines: ['software'], platform: 'rtos' });
  assert.throws(
    () => service.beginTask({ task: 'second task', platform: 'bare-metal' }),
    error => error instanceof ConstraintServiceError && error.code === 'session-limit',
  );
  assert.deepEqual(service.closeTask({ sessionId: task.sessionId }), { schemaVersion: 1, sessionId: task.sessionId, closed: true });
  assert.equal(service.activeSessionCount(), 0);
});

test('expires sessions and releases their active-session capacity', async () => {
  let timestamp = 1_000;
  const service = await fixtureService({ maxSessions: 1, sessionTtlMs: 100, now: () => timestamp });
  const task = service.beginTask({ task: 'driver update', disciplines: ['software'], platform: 'rtos' });
  timestamp += 101;
  assert.equal(service.activeSessionCount(), 0);
  assert.throws(
    () => service.getRuleDetails({ sessionId: task.sessionId, ruleIds: ['TEST-SW-001'] }),
    error => error instanceof ConstraintServiceError && error.code === 'session-missing',
  );
  assert.doesNotThrow(() => service.beginTask({ task: 'replacement task', disciplines: ['software'], platform: 'rtos' }));
});

test('fails closed when a task response exceeds its configured budget', async () => {
  const compiled = await compileKnowledgePackage({ sourceDir: fixtureSource, manifestPath });
  const manifest = structuredClone(compiled.manifest);
  manifest.budgets.standard.singleResponseBytes = 700;
  manifest.budgets.standard.sessionBytes = 1400;
  const service = await fixtureService({ manifest });
  const result = service.beginTask({ task: 'driver update', disciplines: ['software'], platform: 'rtos' });
  assert.equal(result.status, 'budget-insufficient');
  assert.equal(result.constraintWorkflowStatus, 'blocked');
  assert.equal(result.coverageStatus, 'insufficient');
  assert.throws(
    () => service.getRuleDetails({ sessionId: result.sessionId, ruleIds: ['TEST-CORE-001'] }),
    error => error instanceof ConstraintServiceError && error.code === 'workflow-blocked',
  );
});

test('does not mark rule details delivered when the response budget rejects them', async () => {
  const compiled = await compileKnowledgePackage({ sourceDir: fixtureSource, manifestPath });
  const measuringService = await fixtureService();
  const measuredTask = measuringService.beginTask({ task: 'driver update', disciplines: ['software'], platform: 'rtos' });
  const manifest = structuredClone(compiled.manifest);
  manifest.budgets.standard.singleResponseBytes = measuredTask.byteLength + 100;
  manifest.budgets.standard.sessionBytes = measuredTask.byteLength + 100;
  const service = await fixtureService({ manifest });
  const task = service.beginTask({ task: 'driver update', disciplines: ['software'], platform: 'rtos' });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    assert.throws(
      () => service.getRuleDetails({ sessionId: task.sessionId, ruleIds: ['TEST-SW-001'] }),
      error => error instanceof ConstraintServiceError && error.code === 'budget-insufficient',
    );
  }
});

test('exposes four read-only MCP tools and structured controlled errors', async () => {
  const service = await fixtureService();
  const handler = createConstraintMcpHandler(service);
  assert.deepEqual(handler.listTools().tools.map(tool => tool.name), [
    'constraints_package_status',
    'constraints_begin_task',
    'constraints_get_rule_details',
    'constraints_close_task',
  ]);
  const status = await handler.callTool('constraints_package_status', {});
  assert.equal(status.structuredContent.packageId, 'embedkit.ai-embedded-constraint-hub');
  assert.deepEqual(status.structuredContent.capabilities, ['constraints.read']);
  assert.equal(status.isError, undefined);
  const failure = await handler.callTool('missing_tool', {});
  assert.equal(failure.isError, true);
  assert.equal(failure.structuredContent.code, 'unknown-tool');
});

test('rejects missing, negative, and internally inconsistent runtime budgets', async () => {
  const compiled = await compileKnowledgePackage({ sourceDir: fixtureSource, manifestPath });
  for (const mutate of [
    manifest => { delete manifest.budgets.economy; },
    manifest => { manifest.budgets.standard.maxRulesPerResponse = -1; },
    manifest => { manifest.budgets.extended.sessionBytes = manifest.budgets.extended.singleResponseBytes - 1; },
  ]) {
    const manifest = structuredClone(compiled.manifest);
    mutate(manifest);
    assert.throws(
      () => createConstraintService({ manifest, knowledgeIndex: compiled.generated['knowledge-index.json'], ruleCards: compiled.generated['rule-cards.json'] }),
      error => error instanceof ConstraintServiceError && error.code === 'invalid-package',
    );
  }
});

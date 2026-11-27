import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, compileKnowledgePackage } from '../compiler/index.mjs';
import { createConstraintMcpHandler } from '../mcp/handler.mjs';
import { ConstraintServiceError, createConstraintServiceForTesting } from '../runtime/constraint-service.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixtureSource = resolve(here, 'fixtures/source');
const manifestPath = resolve(here, '../manifest.json');

async function fixtureService(options = {}) {
  const compiled = await compileKnowledgePackage({ sourceDir: fixtureSource, manifestPath });
  let id = 0;
  return createConstraintServiceForTesting({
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
  assert.deepEqual(result.mandatoryRuleIds, ['TEST-CORE-001']);
  assert.equal(result.ruleCards.length, 2);
  assert.ok(result.byteLength > 0);
  assert.equal(result.byteLength, Buffer.byteLength(canonicalJson(result)));
});

test('marks an unclassified unknown-platform task conditional and blocked', async () => {
  const service = await fixtureService();
  const result = service.beginTask({ task: '整理说明文字', platform: 'unknown', budgetProfile: 'economy' });
  assert.equal(result.coverageStatus, 'conditional');
  assert.equal(result.constraintWorkflowStatus, 'blocked');
  assert.equal(result.requiredGate.type, 'task-clarification');
  assert.equal(result.knowledgeAccess, 'allowed');
  assert.deepEqual(result.unknownDisciplines, ['task-classification']);
});

test('keeps a pure software task free of unrelated hardware, PCB, and BOM rules', async () => {
  const service = await fixtureService();
  const result = service.beginTask({ task: 'Refactor software driver error handling', requestedDisciplines: ['software'], platform: 'rtos' });
  assert.equal(result.coverageStatus, 'complete');
  assert.deepEqual(result.matchedRuleIds, ['TEST-CORE-001', 'TEST-SW-001']);
  assert.deepEqual(result.detectedDisciplines, ['software']);
});

test('detects GPIO as a software and hardware co-design task', async () => {
  const service = await fixtureService();
  const result = service.beginTask({
    task: '修改GPIO驱动和引脚配置',
    requestedDisciplines: ['software'],
    platform: 'bare-metal',
    hardware: { hazardAssessment: { userDeclaredClasses: ['low-voltage'] } },
  });
  assert.equal(result.coverageStatus, 'conditional');
  assert.equal(result.constraintWorkflowStatus, 'blocked');
  assert.equal(result.requiredGate.type, 'manual-approval');
  assert.equal(result.hazardAssessment.unresolved, true);
  assert.deepEqual(result.detectedDisciplines, ['software', 'hardware', 'verification']);
  assert.ok(result.matchedRuleIds.includes('TEST-HW-001'));
  assert.ok(result.mandatoryRuleIds.includes('TEST-HW-001'));
  assert.ok(result.matchedRuleIds.includes('TEST-VERIFY-001'));
  assert.equal(result.hazardAssessment.effectiveSeverity, 'low');
  assert.ok(result.routingEvidence.some(item => item.discipline === 'hardware' && item.signal === 'gpio'));
});

test('uses word boundaries to avoid current, dashboard, and PowerShell false positives', async () => {
  const service = await fixtureService();
  for (const task of ['Refactor current software implementation', 'Improve dashboard code', 'Update PowerShell code']) {
    const result = service.beginTask({ task, requestedDisciplines: ['software'], platform: 'rtos' });
    assert.deepEqual(result.detectedDisciplines, ['software']);
    assert.equal(result.matchedRuleIds.includes('TEST-HW-001'), false);
    assert.equal(result.matchedRuleIds.includes('TEST-PCB-001'), false);
  }
});

test('routes a power component replacement across hardware, PCB, BOM, and verification', async () => {
  const service = await fixtureService();
  const result = service.beginTask({
    task: '替换电源芯片并审核PCB布局和验证测量结果',
    platform: 'bare-metal',
    hardware: { hazardAssessment: { userDeclaredClasses: ['low-voltage'] } },
  });
  for (const discipline of ['hardware', 'pcb', 'bom', 'verification']) assert.ok(result.detectedDisciplines.includes(discipline));
  for (const id of ['TEST-HW-001', 'TEST-PCB-001', 'TEST-BOM-001', 'TEST-VERIFY-001']) assert.ok(result.matchedRuleIds.includes(id));
});

test('forces manual approval for mains tasks and does not let a low-voltage declaration lower detected risk', async () => {
  const service = await fixtureService();
  const result = service.beginTask({
    task: '修改市电电源输入和测量方案',
    platform: 'bare-metal',
    hardware: { hazardAssessment: { userDeclaredClasses: ['low-voltage'] } },
  });
  assert.equal(result.hazardAssessment.effectiveSeverity, 'critical');
  assert.equal(result.hazardAssessment.manualApprovalRequired, true);
  assert.equal(result.constraintWorkflowStatus, 'blocked');
  assert.equal(result.requiredGate.type, 'manual-approval');
  assert.equal(result.knowledgeAccess, 'allowed');
  assert.ok(result.hazardAssessment.detectedClasses.includes('mains'));
  const details = service.getRuleDetails({ sessionId: result.sessionId, ruleIds: ['TEST-HW-001'] });
  assert.equal(details.details[0].id, 'TEST-HW-001');
});

test('uses artifact evidence additively and blocks partial parses', async () => {
  const service = await fixtureService();
  const result = service.beginTask({
    task: 'Review generated board output',
    requestedDisciplines: ['software'],
    platform: 'bare-metal',
    artifacts: [{ id: 'pcb-1', type: 'pcb', format: 'generic-pcb', sha256: 'ab'.repeat(32), byteLength: 1024, capturedAt: '2026-11-27T00:00:00.000Z', source: 'eda-export', parseStatus: 'partial', limitations: ['net classes unavailable'], unknowns: ['stackup'] }],
  });
  assert.ok(result.detectedDisciplines.includes('pcb'));
  assert.ok(result.detectedDisciplines.includes('hardware'));
  assert.ok(result.detectedDisciplines.includes('verification'));
  assert.ok(result.matchedRuleIds.includes('TEST-PCB-001'));
  assert.equal(result.coverageStatus, 'conditional');
  assert.ok(result.unknownDisciplines.includes('artifact-parsing'));
  assert.equal(result.constraintWorkflowStatus, 'blocked');
});

test('routes a parsed simulation report to hardware verification with artifact evidence', async () => {
  const service = await fixtureService();
  const result = service.beginTask({
    task: 'Review imported analysis',
    platform: 'bare-metal',
    artifacts: [{ id: 'sim-1', type: 'simulation-report', format: 'generic', sha256: 'cd'.repeat(32), byteLength: 2048, capturedAt: '2026-11-27T00:00:00.000Z', source: 'eda-export', parseStatus: 'parsed' }],
  });
  assert.ok(result.detectedDisciplines.includes('hardware'));
  assert.ok(result.detectedDisciplines.includes('verification'));
  assert.ok(result.routingEvidence.some(item => item.artifactId === 'sim-1' && item.discipline === 'hardware'));
});

test('detects hyphenated high-voltage hazards and keeps user-only low voltage unresolved', async () => {
  const service = await fixtureService();
  const high = service.beginTask({ task: 'Review high-voltage isolation', platform: 'bare-metal' });
  assert.equal(high.hazardAssessment.effectiveSeverity, 'high');
  assert.equal(high.requiredGate.type, 'manual-approval');
  const low = service.beginTask({ task: 'Review hardware interface', platform: 'bare-metal', hardware: { hazardAssessment: { userDeclaredClasses: ['low-voltage'] } } });
  assert.equal(low.hazardAssessment.effectiveSeverity, 'low');
  assert.equal(low.hazardAssessment.unresolved, true);
  assert.equal(low.requiredGate.type, 'manual-approval');
});

test('uses bounded engineering evidence to assess risk without treating it as approval', async () => {
  const service = await fixtureService();
  const evidence = {
    id: 'risk-1',
    hazardClass: 'low-voltage',
    evidenceType: 'measured',
    assessmentResult: 'supports',
    quantities: [{ dimension: 'voltage', minimum: 0, maximum: 5.2, unitCode: 'V', conditions: ['all supported supply modes'], evidenceLevel: 'measured' }],
    conditions: ['hardware revision A under normal and boundary supply'],
    hardwareRevision: 'A',
    capturedAt: '2026-11-27T00:00:00.000Z',
    sourceReference: 'https://example.com/evidence/risk-1',
    limitations: ['does not constitute release approval'],
  };
  const low = service.beginTask({ task: 'Review hardware interface', requestedDisciplines: ['hardware'], platform: 'bare-metal', hardware: { riskEvidence: [evidence] } });
  assert.equal(low.hazardAssessment.assessmentStatus, 'assessed-low');
  assert.equal(low.hazardAssessment.unresolved, false);
  assert.equal(low.hazardAssessment.manualApprovalRequired, false);
  assert.deepEqual(low.hazardAssessment.evidenceIds, ['risk-1']);
  assert.equal(low.constraintWorkflowStatus, 'plan-required');

  const highEvidence = { ...evidence, id: 'risk-2', hazardClass: 'high-voltage' };
  const high = service.beginTask({ task: 'Review hardware interface', requestedDisciplines: ['hardware'], platform: 'bare-metal', hardware: { riskEvidence: [highEvidence] } });
  assert.equal(high.hazardAssessment.assessmentStatus, 'assessed-high');
  assert.equal(high.hazardAssessment.manualApprovalRequired, true);
  assert.equal(high.requiredGate.type, 'manual-approval');

  const incomplete = { ...evidence, id: 'risk-3', quantities: [{ dimension: 'voltage', typical: 5, unitCode: 'V', conditions: ['single nominal measurement'], evidenceLevel: 'measured' }] };
  const uncertain = service.beginTask({ task: 'Review hardware interface', requestedDisciplines: ['hardware'], platform: 'bare-metal', hardware: { riskEvidence: [incomplete] } });
  assert.equal(uncertain.hazardAssessment.assessmentStatus, 'evidence-insufficient');
  assert.equal(uncertain.hazardAssessment.unresolved, true);
});

test('returns conflict when simultaneously selected hardware rules conflict', async () => {
  const compiled = await compileKnowledgePackage({ sourceDir: fixtureSource, manifestPath });
  const knowledgeIndex = structuredClone(compiled.generated['knowledge-index.json']);
  knowledgeIndex.rules.find(rule => rule.id === 'TEST-HW-001').conflictsWith = ['TEST-BOM-001'];
  const service = await fixtureService({ knowledgeIndex });
  const result = service.beginTask({
    task: '器件替代和硬件审核',
    platform: 'bare-metal',
    hardware: { hazardAssessment: { userDeclaredClasses: ['low-voltage'] } },
  });
  assert.equal(result.coverageStatus, 'conflict');
  assert.equal(result.constraintWorkflowStatus, 'blocked');
  assert.equal(result.requiredGate.type, 'conflict-resolution');
  assert.equal(result.knowledgeAccess, 'allowed');
  assert.deepEqual(result.conflicts, [['TEST-BOM-001', 'TEST-HW-001']]);
  const details = service.getRuleDetails({ sessionId: result.sessionId, ruleIds: result.conflicts[0] });
  assert.equal(details.details.length, 2);
});

test('rejects invalid artifact evidence and unknown hazard classes', async () => {
  const service = await fixtureService();
  assert.throws(
    () => service.beginTask({ task: 'Review PCB', platform: 'bare-metal', artifacts: [{ id: 'bad', type: 'pcb', format: 'x', sha256: 'bad', byteLength: 1, parseStatus: 'parsed' }] }),
    error => error instanceof ConstraintServiceError && error.code === 'invalid-request',
  );
  assert.throws(
    () => service.beginTask({ task: 'Review hardware', platform: 'bare-metal', hardware: { hazardAssessment: { userDeclaredClasses: ['imaginary-hazard'] } } }),
    error => error instanceof ConstraintServiceError && error.code === 'invalid-request',
  );
  const artifact = { id: 'same', type: 'pcb', format: 'x', sha256: 'ab'.repeat(32), byteLength: 1, capturedAt: '2026-11-27T00:00:00.000Z', source: 'eda-export', parseStatus: 'parsed' };
  assert.throws(
    () => service.beginTask({ task: 'Review PCB', artifacts: [artifact, artifact] }),
    error => error instanceof ConstraintServiceError && error.code === 'invalid-request',
  );
  assert.throws(
    () => service.beginTask({ task: 'Review PCB', unexpected: 'not allowed' }),
    error => error instanceof ConstraintServiceError && error.code === 'invalid-request',
  );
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
  assert.equal(result.requiredGate.type, 'budget-increase');
  assert.equal(result.knowledgeAccess, 'limited');
  assert.throws(
    () => service.getRuleDetails({ sessionId: result.sessionId, ruleIds: ['TEST-CORE-001'] }),
    error => error instanceof ConstraintServiceError && error.code === 'knowledge-access-limited',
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

test('paginates optional compact rules with one-use session-bound cursors', async () => {
  const compiled = await compileKnowledgePackage({ sourceDir: fixtureSource, manifestPath });
  const manifest = structuredClone(compiled.manifest);
  manifest.budgets.standard.maxRulesPerResponse = 2;
  const service = await fixtureService({ manifest });
  const first = service.beginTask({ task: '替换电源芯片并审核PCB布局和验证测量结果', platform: 'bare-metal', hardware: { hazardAssessment: { userDeclaredClasses: ['low-voltage'] } } });
  assert.equal(first.ruleCards.length, 2);
  assert.ok(first.nextCursor);
  const firstCursor = first.nextCursor;
  const other = service.beginTask({ task: 'Refactor software driver', platform: 'rtos' });
  assert.throws(
    () => service.getTaskPage({ sessionId: other.sessionId, cursor: firstCursor }),
    error => error instanceof ConstraintServiceError && error.code === 'cursor-invalid',
  );
  const delivered = [...first.ruleCards.map(card => card.ruleId)];
  let cursor = first.nextCursor;
  let consumedCursor;
  while (cursor) {
    consumedCursor = cursor;
    const page = service.getTaskPage({ sessionId: first.sessionId, cursor });
    assert.ok(page.ruleCards.length <= 2);
    delivered.push(...page.ruleIds);
    cursor = page.nextCursor;
  }
  assert.deepEqual(new Set(delivered), new Set(first.matchedRuleIds));
  assert.throws(
    () => service.getTaskPage({ sessionId: first.sessionId, cursor: consumedCursor }),
    error => error instanceof ConstraintServiceError && error.code === 'cursor-invalid',
  );
});

test('exposes five read-only MCP tools and structured controlled errors', async () => {
  const service = await fixtureService();
  const handler = createConstraintMcpHandler(service);
  assert.deepEqual(handler.listTools().tools.map(tool => tool.name), [
    'constraints_package_status',
    'constraints_begin_task',
    'constraints_get_rule_details',
    'constraints_get_task_page',
    'constraints_close_task',
  ]);
  const status = await handler.callTool('constraints_package_status', {});
  assert.equal(status.structuredContent.packageId, 'embedkit.ai-embedded-constraint-hub');
  assert.deepEqual(status.structuredContent.capabilities, ['constraints.read']);
  assert.equal(status.isError, undefined);
  assert.equal(status._meta.constraintHubTransport.mode, 'compatibility');
  assert.ok(status._meta.constraintHubTransport.transportByteLength >= status._meta.constraintHubTransport.contentBytes);
  assert.ok(status._meta.constraintHubTransport.estimatedModelTokensCeiling > 0);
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
      () => createConstraintServiceForTesting({ manifest, knowledgeIndex: compiled.generated['knowledge-index.json'], ruleCards: compiled.generated['rule-cards.json'] }),
      error => error instanceof ConstraintServiceError && error.code === 'invalid-package',
    );
  }
});

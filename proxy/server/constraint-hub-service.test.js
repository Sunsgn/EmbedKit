import assert from 'node:assert/strict';
import test from 'node:test';
import { createConstraintHubService } from './constraint-hub-service.js';

test('keeps candidate preview disabled and exposes no project write capability by default', async () => {
  let calls = 0; const service = createConstraintHubService({ probe: async () => { calls += 1; return { ok: true }; } });
  assert.deepEqual(service.status(), { schemaVersion: 1, available: true, enabled: false, mode: 'disabled', readOnly: true, formalRelease: false, projectWrites: false, health: 'not-run', lastCheckedAt: null, package: null, error: null, limits: { selfTestTimeoutMs: 20000, maxCapturedBytes: 65536 }, boundary: 'Candidate preview is disabled by default. Enablement requires an explicit local Agent environment setting.' });
  const result = await service.selfTest(); assert.equal(result.status, 409); assert.equal(result.error.code, 'candidate-preview-disabled'); assert.equal(calls, 0);
  await assert.rejects(service.importRelease({ confirmed: true }), error => error.code === 'package-store-unavailable');
});

test('fails closed when package import has no trusted local approval adapter', async () => {
  let imports = 0;
  const packageStore = { importRelease: async () => { imports += 1; return { imported: true }; } };
  const disabled = createConstraintHubService({ packageStore });
  await assert.rejects(disabled.importRelease({ confirmed: true }), error => error.code === 'local-approval-unavailable'); assert.equal(imports, 0);
  const denied = createConstraintHubService({ packageStore, authorizeImport: async () => false });
  await assert.rejects(denied.importRelease({ confirmed: true }), error => error.code === 'local-approval-required'); assert.equal(imports, 0);
  const approved = createConstraintHubService({ packageStore, authorizeImport: async () => true });
  assert.equal((await approved.importRelease({ confirmed: true })).imported, true); assert.equal(imports, 1);
});

test('runs one bounded read-only self-test and records only public package evidence', async () => {
  let calls = 0, release;
  const probe = () => { calls += 1; return new Promise(resolve => { release = resolve; }); };
  const service = createConstraintHubService({ candidateEnabled: true, probe, clock: () => '2026-12-01T00:00:00.000Z' });
  const first = service.selfTest(), second = service.selfTest();
  await new Promise(resolve => setImmediate(resolve)); assert.equal(calls, 1);
  release({ ok: true, packageVersion: 'candidate', packageSha256: 'ab'.repeat(32), ruleCount: 25, mode: 'full-candidate-preview', absolutePath: 'must-not-leak' });
  const [left, right] = await Promise.all([first, second]); assert.equal(left.status, 200); assert.deepEqual(right, left);
  assert.equal(left.constraintHub.health, 'passed'); assert.equal(left.constraintHub.package.ruleCount, 25); assert.equal(JSON.stringify(left).includes('absolutePath'), false);
});

test('isolates probe failures and preserves a structured diagnostic status', async () => {
  const service = createConstraintHubService({ candidateEnabled: true, probe: async () => { throw new Error('sensitive path'); }, clock: () => '2026-12-01T00:00:00.000Z' });
  const result = await service.selfTest(); assert.equal(result.status, 503); assert.equal(result.error.code, 'internal-error'); assert.equal(JSON.stringify(result).includes('sensitive path'), false); assert.equal(service.status().health, 'failed');
});

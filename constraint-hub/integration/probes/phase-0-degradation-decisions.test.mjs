import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDegradationDecisions, reuseDecisionTimestamp } from './phase-0-degradation-decisions.mjs';

const evidence = { schema: 'embedkit.constraint-integration-local-compatibility-evidence', version: 1, runtime: { status: 'passed', readOnly: true, formalRelease: false }, clients: [{ id: 'codex', detected: true, projectConfig: { matchesCandidateLauncher: true }, realCallStatus: 'not-run-human-gate' }, { id: 'gemini-cli', detected: false, projectConfig: { matchesCandidateLauncher: true }, realCallStatus: 'not-run-human-gate' }] };

test('closes every unresolved decision by disabling unsupported production capabilities', () => {
  const result = buildDegradationDecisions(evidence);
  assert.equal(result.outcome, 'completed-with-read-only-degradation');
  assert.deepEqual(result.decisions.map(item => item.id), ['D0-01', 'D0-02', 'D0-03', 'D0-04', 'D0-05', 'D0-06', 'D0-07', 'D0-08']);
  assert.deepEqual(result.capabilityDeclaration.releaseSupportedClients, []);
  assert.deepEqual(result.capabilityDeclaration.candidateDetectedClients, ['codex']);
  assert.deepEqual(result.capabilityDeclaration.unsupportedClients, ['gemini-cli']);
  assert.equal(result.capabilityDeclaration.projectConfigurationWrites, false);
  assert.equal(result.capabilityDeclaration.candidateRuntimeDefaultEnabled, false);
});

test('refuses to turn an unverified or formal runtime into a degradation decision', () => {
  assert.throws(() => buildDegradationDecisions({ ...evidence, runtime: { status: 'failed', readOnly: true, formalRelease: false } }), /not verified/);
  assert.throws(() => buildDegradationDecisions({ ...evidence, runtime: { status: 'passed', readOnly: true, formalRelease: true } }), /not verified/);
  assert.throws(() => buildDegradationDecisions({ ...evidence, clients: [{ ...evidence.clients[0], realCallStatus: 'passed' }] }), /separate reviewed/);
});

test('keeps generated decision evidence stable until a capability fact changes', () => {
  const previous = { ...buildDegradationDecisions(evidence), generatedAt: 'before' }, current = { ...previous, generatedAt: 'after' };
  assert.equal(reuseDecisionTimestamp(previous, current).generatedAt, 'before');
  assert.equal(reuseDecisionTimestamp(previous, { ...current, outcome: 'changed' }).generatedAt, 'after');
});

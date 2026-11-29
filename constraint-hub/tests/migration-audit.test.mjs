import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { auditFullMigration } from '../migration/audit-full-migration.mjs';
import { buildRepresentativeCandidate } from '../migration/build-representative.mjs';
import { validateReleaseCandidate } from '../release/validate-candidate.mjs';

const testDirectory = dirname(fileURLToPath(import.meta.url));
const hubRoot = resolve(testDirectory, '..');
const worktreeRoot = resolve(hubRoot, '..');

function primaryCheckoutRoot(root) {
  const gitEntry = resolve(root, '.git');
  if (statSync(gitEntry).isDirectory()) return root;
  const gitDirectory = readFileSync(gitEntry, 'utf8').match(/^gitdir:\s*(.+)\s*$/i)?.[1];
  assert.ok(gitDirectory);
  return resolve(gitDirectory, '../../..');
}

test('audits the complete authoritative package without claiming formal release readiness', async () => {
  const authorityRoot = resolve(primaryCheckoutRoot(worktreeRoot), 'docs/嵌入式开发/V6.0_本地启动包/out/最终版/AI嵌入式全栈开发约束');
  const report = await auditFullMigration({ authorityRoot });
  assert.deepEqual(report.authority, {
    packageVersion: '1.5.0-alpha.1',
    fileCount: 98,
    markdownCount: 86,
    aggregateSha256: 'ffcba5c53c1cebd82f5b3424237bd7305b864a6042d424672623f9298e0c59d7',
  });
  assert.equal(report.coverage.activeRuleCount, 22);
  assert.equal(report.coverage.mappedRuleCount, 22);
  assert.equal(report.coverage.remainingRuleCount, 0);
  assert.equal(report.coverage.stableAnchorCount, 22);
  assert.deepEqual(report.coverage.remainingByAuthorityFile, {});
  assert.equal(report.gates.baselineVerified, true);
  assert.equal(report.gates.registryVerified, true);
  assert.equal(report.gates.fullRuleMappingComplete, true);
  assert.equal(report.gates.formalReleaseReady, false);
  assert.equal(report.releaseBlockers.length, 3);
  assert.ok(report.releaseBlockers.every(blocker => !blocker.includes('structurally mapped')));
  assert.equal(report.fileClassifications.length, 98);
  assert.equal(Object.values(report.coverage.classificationCounts).reduce((sum, count) => sum + count, 0), 98);
});

test('builds and validates all 22 stable rules without claiming a formal release', { timeout: 30_000 }, async () => {
  const authorityRoot = resolve(primaryCheckoutRoot(worktreeRoot), 'docs/嵌入式开发/V6.0_本地启动包/out/最终版/AI嵌入式全栈开发约束');
  const output = await mkdtemp(join(tmpdir(), 'embedkit-full-migration-'));
  try {
    const report = await buildRepresentativeCandidate({
      authorityRoot,
      outputDir: output,
      mapPath: resolve(hubRoot, 'migration/full-rule-map.json'),
    });
    assert.equal(report.candidate.ruleCount, 22);
    assert.equal(report.candidate.publishedRuleCount, 0);
    assert.equal(report.candidate.routingReview.length, 9);
    assert.ok(report.candidate.routingReview.every(review => review.passed));
    const validated = await validateReleaseCandidate({
      authorityRoot,
      candidateRoot: output,
      now: () => '2026-11-29T00:00:00.000Z',
    });
    assert.equal(validated.evidence.generatedAt, '2026-11-29T00:00:00.000Z');
    assert.deepEqual(validated.evidence.checks.software.summary, { errors: 0, warnings: 0 });
    assert.deepEqual(validated.evidence.checks.unitTests.summary, { passed: 27, failed: 0 });
    assert.deepEqual(validated.evidence.checks.hardware.summary, { markdown: 86, pass: 68, fail: 0 });
    assert.equal(validated.evidence.candidate.runtimeBundleSha256, report.candidate.runtimeBundleSha256);
    assert.equal(validated.evidence.decision.formalRelease, false);
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});

test('refuses to write candidate validation evidence inside the authoritative package', async () => {
  const authorityRoot = resolve(primaryCheckoutRoot(worktreeRoot), 'docs/嵌入式开发/V6.0_本地启动包/out/最终版/AI嵌入式全栈开发约束');
  await assert.rejects(
    validateReleaseCandidate({ authorityRoot, candidateRoot: resolve(authorityRoot, 'candidate-output') }),
    /outside the authoritative package/,
  );
});

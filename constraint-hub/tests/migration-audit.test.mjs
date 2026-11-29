import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { auditFullMigration } from '../migration/audit-full-migration.mjs';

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
  assert.equal(report.coverage.representativeRuleCount, 10);
  assert.equal(report.coverage.remainingRuleCount, 12);
  assert.equal(report.coverage.stableAnchorCount, 22);
  assert.deepEqual(Object.keys(report.coverage.remainingByAuthorityFile), [
    'disciplines/嵌入式软件工程规范.md',
    'disciplines/真实测试与交付规范.md',
  ]);
  assert.equal(report.gates.baselineVerified, true);
  assert.equal(report.gates.registryVerified, true);
  assert.equal(report.gates.fullRuleMappingComplete, false);
  assert.equal(report.gates.formalReleaseReady, false);
  assert.ok(report.releaseBlockers.length >= 4);
  assert.equal(report.fileClassifications.length, 98);
  assert.equal(Object.values(report.coverage.classificationCounts).reduce((sum, count) => sum + count, 0), 98);
});

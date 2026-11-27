import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, extractAnchoredSection, inventoryDirectory, normalizeText, sha256 } from '../compiler/index.mjs';
import { buildRepresentativeCandidate } from '../migration/build-representative.mjs';
import { extractHeadingSection, verifyIdProposals } from '../migration/verify-id-proposals.mjs';
import { loadConstraintRuntimeBundle } from '../runtime/package-loader.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const manifestPath = resolve(here, '../manifest.json');

test('builds a reviewed candidate without modifying its authoritative source', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'embedkit-migration-'));
  const authority = join(temporary, 'authority');
  const sourcePath = 'rules/01_core.md';
  const absoluteSource = join(authority, ...sourcePath.split('/'));
  await mkdir(dirname(absoluteSource), { recursive: true });
  const content = '<a id="PLAN-GATE-001"></a>\n## 1. PLAN-GATE-001 Plan first\n\nCreate and review a plan before changes.\n';
  await writeFile(absoluteSource, content, 'utf8');
  const before = await readFile(absoluteSource, 'utf8');
  const inventory = await inventoryDirectory(authority);
  const sourceSha256 = sha256(normalizeText(content));
  const section = extractAnchoredSection(normalizeText(content), { anchor: 'PLAN-GATE-001' });
  const baselinePath = join(temporary, 'baseline.json');
  const mapPath = join(temporary, 'map.json');
  await writeFile(baselinePath, canonicalJson({
    schemaVersion: 1,
    fileCount: inventory.fileCount,
    markdownCount: inventory.markdownCount,
    aggregateSha256: inventory.aggregateSha256,
    representativeFiles: [{ path: sourcePath, sha256: sourceSha256, classification: 'structured-rule-candidate' }],
  }, true), 'utf8');
  await writeFile(mapPath, canonicalJson({
    schemaVersion: 1,
    baselineAggregateSha256: inventory.aggregateSha256,
    rules: [{
      id: 'PLAN-GATE-001', sourcePath, sourceSha256, anchor: 'PLAN-GATE-001', heading: section.heading,
      quoteSha256: sha256(section.quote), type: 'workflow', severity: 'blocking', activationScope: 'global', priority: 1000,
      disciplines: ['core'], triggers: ['modify'], appliesTo: ['changes'], excludes: [], platformScope: ['platform-independent'],
      requirement: 'Create and review a plan.', preservedConditions: ['before changes'], preservedExceptions: [],
      verificationSummary: ['plan review exists'], verification: ['check plan'], requires: [], evidenceLevel: 'documented',
    }],
    referenceOnly: [],
  }, true), 'utf8');

  const output = join(temporary, 'candidate');
  const report = await buildRepresentativeCandidate({ authorityRoot: authority, outputDir: output, baselinePath, mapPath, manifestPath });
  assert.equal(report.candidate.ruleCount, 1);
  assert.equal(report.candidate.publishedRuleCount, 0);
  assert.equal(report.candidate.prospectiveGlobalBlockingRuleCount, 1);
  assert.equal(await readFile(absoluteSource, 'utf8'), before);
  const bundle = await loadConstraintRuntimeBundle(join(output, 'runtime'));
  assert.equal(bundle.verified, true);
  assert.equal(bundle.knowledgeIndex.rules[0].sourceLocations[0].quoteSha256, sha256(section.quote));
});

test('rejects candidate output inside the authoritative source', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'embedkit-migration-scope-'));
  const authority = join(temporary, 'authority');
  await mkdir(authority);
  await assert.rejects(
    buildRepresentativeCandidate({ authorityRoot: authority, outputDir: join(authority, 'candidate') }),
    /outside the authoritative source directory/,
  );
});

test('verifies proposal-only IDs without turning them into runtime rules', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'embedkit-id-proposals-'));
  const authority = join(temporary, 'authority');
  const sourcePath = 'disciplines/hardware.md';
  const absoluteSource = join(authority, ...sourcePath.split('/'));
  await mkdir(dirname(absoluteSource), { recursive: true });
  const content = '# Hardware\n\n## 1. Input baseline\n\nRecord versions and unknowns.\n\n## 2. Design\n';
  await writeFile(absoluteSource, content, 'utf8');
  const inventory = await inventoryDirectory(authority);
  const section = extractHeadingSection(normalizeText(content), { headingLevel: 2, heading: '1. Input baseline' });
  const baselinePath = join(temporary, 'baseline.json');
  const registryPath = join(temporary, 'proposals.json');
  await writeFile(baselinePath, canonicalJson({
    fileCount: inventory.fileCount,
    markdownCount: inventory.markdownCount,
    aggregateSha256: inventory.aggregateSha256,
  }, true), 'utf8');
  await writeFile(registryPath, canonicalJson({
    schemaVersion: 1,
    status: 'proposal-only',
    baselineAggregateSha256: inventory.aggregateSha256,
    proposals: [{
      proposedId: 'HW-BASELINE-001', sourcePath, sourceSha256: inventory.files[0].sha256,
      headingLevel: 2, heading: '1. Input baseline', sectionSha256: sha256(section),
      proposedSeverity: 'required', proposedActivationScope: 'matched-task', disciplines: ['hardware'],
      rationale: 'Bind hardware inputs.', nonGoals: ['Do not publish'], adoptionGate: 'Add an authoritative anchor first.',
    }],
    reviews: [
      { perspective: 'user', decision: 'pass-with-gate', findings: ['useful'] },
      { perspective: 'technical-cross-discipline', decision: 'pass-with-gate', findings: ['bounded'] },
      { perspective: 'verification-delivery', decision: 'pass-with-gate', findings: ['traceable'] },
    ],
  }, true), 'utf8');
  const result = await verifyIdProposals({ authorityRoot: authority, baselinePath, registryPath });
  assert.equal(result.status, 'proposal-only');
  assert.equal(result.proposalCount, 1);
  const registry = JSON.parse(await readFile(registryPath, 'utf8'));
  registry.proposals[0].proposedSeverity = 'blocking';
  await writeFile(registryPath, canonicalJson(registry, true), 'utf8');
  await assert.rejects(
    verifyIdProposals({ authorityRoot: authority, baselinePath, registryPath }),
    /cannot introduce a blocking rule/,
  );
});

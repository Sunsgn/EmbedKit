import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { canonicalJson, compileKnowledgePackage, sha256 } from '../compiler/index.mjs';
import { createRuntime } from '../mcp/stdio-server.mjs';
import { releaseSigningPayload, verifyFormalRelease } from '../release/verify-formal-release.mjs';

const testDirectory = dirname(fileURLToPath(import.meta.url));
const hubRoot = resolve(testDirectory, '..');

async function writeJson(path, value) {
  await writeFile(path, canonicalJson(value, true), 'utf8');
}

async function createFormalReleaseFixture(root) {
  const releaseRoot = resolve(root, 'release');
  const releaseRuntime = resolve(releaseRoot, 'runtime');
  const rollbackRuntime = resolve(releaseRoot, 'rollback-runtime');
  const sourceDir = resolve(hubRoot, 'tests/fixtures/source');
  const manifest = JSON.parse(await readFile(resolve(hubRoot, 'manifest.json'), 'utf8'));
  const rollbackManifestPath = resolve(root, 'rollback-manifest.json');
  await writeJson(rollbackManifestPath, { ...manifest, packageVersion: '0.3.9-test' });
  const releaseCompiled = await compileKnowledgePackage({ sourceDir, manifestPath: resolve(hubRoot, 'manifest.json'), outputDir: releaseRuntime });
  const rollbackCompiled = await compileKnowledgePackage({ sourceDir, manifestPath: rollbackManifestPath, outputDir: rollbackRuntime });
  const candidateHash = sha256('validated-candidate-runtime');
  const authorityHash = sha256('authoritative-package');
  const emptyOutputHash = sha256('');
  const evidence = {
    schemaVersion: 1,
    generatedAt: '2024-11-27T00:00:00.000Z',
    authority: { fileCount: 98, markdownCount: 86, aggregateSha256: authorityHash },
    candidate: {
      packageId: releaseCompiled.manifest.packageId,
      packageVersion: releaseCompiled.manifest.packageVersion,
      ruleCount: releaseCompiled.report.ruleCount,
      sourcePackageSha256: releaseCompiled.manifest.sourcePackageSha256,
      runtimeBundleSha256: candidateHash,
    },
    environment: { platform: 'win32-x64', nodeVersion: process.version, pythonVersion: 'Python 3.12', powerShellVersion: '7.5' },
    checks: {
      software: { status: 'passed', command: 'software', summary: { errors: 0, warnings: 0 }, outputSha256: emptyOutputHash },
      unitTests: { status: 'passed', command: 'unit', summary: { passed: 27, failed: 0 }, outputSha256: emptyOutputHash },
      hardware: { status: 'passed', command: 'hardware', summary: { markdown: 86, pass: 68, fail: 0 }, outputSha256: emptyOutputHash },
    },
    decision: { status: 'candidate-validated', formalRelease: false, releaseBlockers: ['Awaiting independent formal release proof'] },
  };
  const approval = {
    schemaVersion: 1,
    scope: 'constraint-runtime-release',
    decision: 'approved',
    packageId: releaseCompiled.manifest.packageId,
    packageVersion: releaseCompiled.manifest.packageVersion,
    candidateRuntimeBundleSha256: candidateHash,
    releaseRuntimeBundleSha256: releaseCompiled.manifest.runtimeBundleSha256,
    authorityAggregateSha256: authorityHash,
    approvedBy: 'release-reviewer',
    approvedAt: '2024-11-28T00:00:00.000Z',
    expiresAt: '2100-01-01T00:00:00.000Z',
  };
  const rollbackRegistry = {
    schemaVersion: 1,
    activeRuntimeBundleSha256: releaseCompiled.manifest.runtimeBundleSha256,
    registeredBy: 'release-reviewer',
    registeredAt: '2024-11-28T00:00:00.000Z',
    rollback: {
      packageId: rollbackCompiled.manifest.packageId,
      packageVersion: rollbackCompiled.manifest.packageVersion,
      runtimeBundleSha256: rollbackCompiled.manifest.runtimeBundleSha256,
      relativePath: 'rollback-runtime',
    },
  };
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyBytes = publicKey.export({ format: 'der', type: 'spki' });
  const keyId = `ed25519:${sha256(publicKeyBytes)}`;
  const signedAt = '2024-11-29T00:00:00.000Z';
  const payload = releaseSigningPayload({ releaseBundle: releaseCompiled, evidence, approval, rollbackRegistry, signingKeyId: keyId, signedAt });
  const signatureBase64 = sign(null, Buffer.from(canonicalJson(payload)), privateKey).toString('base64');
  const proof = { schemaVersion: 1, payload, signatureAlgorithm: 'Ed25519', signatureBase64 };
  const trustedKeys = {
    schemaVersion: 1,
    keys: [{ keyId, algorithm: 'Ed25519', publicKeySpkiBase64: publicKeyBytes.toString('base64'), status: 'active', notBefore: '2020-01-01T00:00:00.000Z', notAfter: '2100-01-01T00:00:00.000Z' }],
  };
  const runtimeManifestPath = resolve(releaseRuntime, 'package-manifest.json');
  const runtimeManifest = JSON.parse(await readFile(runtimeManifestPath, 'utf8'));
  await writeJson(runtimeManifestPath, { ...runtimeManifest, trustStatus: 'signed', signatureAlgorithm: 'Ed25519', signature: signatureBase64, signingKeyId: keyId });
  await Promise.all([
    writeJson(resolve(releaseRoot, 'candidate-validation-evidence.json'), evidence),
    writeJson(resolve(releaseRoot, 'release-approval.json'), approval),
    writeJson(resolve(releaseRoot, 'release-proof.json'), proof),
    writeJson(resolve(releaseRoot, 'rollback-registry.json'), rollbackRegistry),
  ]);
  const trustedKeysPath = resolve(root, 'trusted-keys.json');
  await writeJson(trustedKeysPath, trustedKeys);
  return { releaseRoot, trustedKeysPath, approval };
}

test('verifies every formal release gate before exposing a formal MCP runtime', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-formal-release-'));
  try {
    const fixture = await createFormalReleaseFixture(root);
    const verified = await verifyFormalRelease({ releaseRoot: fixture.releaseRoot, trustedKeysPath: fixture.trustedKeysPath, now: () => '2026-11-29T12:00:00.000Z' });
    assert.equal(verified.boundary.formalRelease, true);
    assert.equal(verified.boundary.releaseProofVerified, true);
    assert.equal(verified.boundary.publishedRuleCount, 6);
    const runtime = await createRuntime({ 'formal-release-root': fixture.releaseRoot, 'trusted-keys': fixture.trustedKeysPath });
    assert.equal(runtime.boundary.mode, 'formal-release');
    assert.equal(runtime.service.packageStatus().ruleCount, 6);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('fails closed when an approved release artifact changes after signing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-formal-release-tamper-'));
  try {
    const fixture = await createFormalReleaseFixture(root);
    await writeJson(resolve(fixture.releaseRoot, 'release-approval.json'), { ...fixture.approval, approvedBy: 'different-reviewer' });
    await assert.rejects(
      verifyFormalRelease({ releaseRoot: fixture.releaseRoot, trustedKeysPath: fixture.trustedKeysPath, now: () => '2026-11-29T12:00:00.000Z' }),
      /payload differs/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('fails closed when the signing key is revoked', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-formal-release-revoked-'));
  try {
    const fixture = await createFormalReleaseFixture(root);
    const keys = JSON.parse(await readFile(fixture.trustedKeysPath, 'utf8'));
    keys.keys[0].status = 'revoked';
    await writeJson(fixture.trustedKeysPath, keys);
    await assert.rejects(
      verifyFormalRelease({ releaseRoot: fixture.releaseRoot, trustedKeysPath: fixture.trustedKeysPath, now: () => '2026-11-29T12:00:00.000Z' }),
      /not actively trusted/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('refuses to take its trust root from inside the release directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-formal-release-trust-root-'));
  try {
    const fixture = await createFormalReleaseFixture(root);
    await assert.rejects(
      verifyFormalRelease({ releaseRoot: fixture.releaseRoot, trustedKeysPath: resolve(fixture.releaseRoot, 'release-approval.json') }),
      /outside the formal release directory/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

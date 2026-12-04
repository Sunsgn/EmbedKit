import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createConstraintPackageStore } from './constraint-package-store.js';

const hash = 'ab'.repeat(32);
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-package-store-')), release = join(root, 'selected-release'), trust = join(root, 'trusted.json'), store = join(root, 'store');
  await mkdir(join(release, 'runtime'), { recursive: true }); await writeFile(join(release, 'runtime', 'package.json'), '{}'); await writeFile(trust, '{}');
  const selections = new Map([['release', { path: release }], ['trust', { path: trust }]]);
  const getSelection = (id, kind) => { const value = selections.get(id); if (!value) throw new Error(`missing ${kind}`); return value; };
  const verifyRelease = async () => ({ releaseBundle: { manifest: { packageId: 'constraints', packageVersion: '1.0.0', runtimeBundleSha256: hash } }, boundary: { formalRelease: true, releaseProofVerified: true, rollbackRuntimeBundleSha256: 'cd'.repeat(32), signingKeyId: 'ed25519:test' } });
  return { root, release, trust, store, getSelection, verifyRelease };
}

test('requires confirmation, verifies first and stores only relative content-addressed metadata', async () => {
  const value = await fixture();
  try {
    const store = createConstraintPackageStore({ rootDir: value.store, getSelection: value.getSelection, verifyRelease: value.verifyRelease, now: () => '2026-12-01T00:00:00.000Z' });
    await assert.rejects(store.importRelease({ releaseSelectionId: 'release', trustedKeysSelectionId: 'trust' }), error => error.code === 'confirmation-required');
    const imported = await store.importRelease({ releaseSelectionId: 'release', trustedKeysSelectionId: 'trust', confirmed: true });
    assert.equal(imported.imported, true); assert.equal(imported.release.relativePath, `releases/${hash}`); assert.equal(JSON.stringify(imported).includes(value.root), false);
    const duplicate = await store.importRelease({ releaseSelectionId: 'release', trustedKeysSelectionId: 'trust', confirmed: true }); assert.equal(duplicate.duplicate, true);
    const registry = JSON.parse(await readFile(join(value.store, 'registry.json'), 'utf8')); assert.equal(registry.releases.length, 1); assert.equal(registry.activeRuntimeBundleSha256, null);
  } finally { await rm(value.root, { recursive: true, force: true }); }
});

test('fails closed before verification for a trust root inside the release or an unsafe tree', async t => {
  const value = await fixture();
  try {
    let verifies = 0; const verifyRelease = async options => { verifies += 1; return value.verifyRelease(options); };
    const inside = join(value.release, 'trusted.json'); await writeFile(inside, '{}');
    const getInside = id => ({ path: id === 'release' ? value.release : inside });
    const insideStore = createConstraintPackageStore({ rootDir: value.store, getSelection: getInside, verifyRelease });
    await assert.rejects(insideStore.importRelease({ releaseSelectionId: 'release', trustedKeysSelectionId: 'trust', confirmed: true }), error => error.code === 'unsafe-trust-root'); assert.equal(verifies, 0);
    const link = join(value.release, 'runtime', 'link.json');
    try { await symlink(value.trust, link); } catch { t.diagnostic('symbolic link creation unavailable'); return; }
    const unsafeStore = createConstraintPackageStore({ rootDir: join(value.root, 'other-store'), getSelection: value.getSelection, verifyRelease });
    await assert.rejects(unsafeStore.importRelease({ releaseSelectionId: 'release', trustedKeysSelectionId: 'trust', confirmed: true }), error => error.code === 'unsafe-release'); assert.equal(verifies, 0);
  } finally { await rm(value.root, { recursive: true, force: true }); }
});

test('preserves read-only recovery status when the registry is damaged', async () => {
  const value = await fixture();
  try {
    await mkdir(value.store, { recursive: true }); await writeFile(join(value.store, 'registry.json'), '{broken');
    const store = createConstraintPackageStore({ rootDir: value.store, getSelection: value.getSelection, verifyRelease: value.verifyRelease });
    assert.deepEqual(await store.status(), { schemaVersion: 1, state: 'read-only-recovery', releaseCount: 0, activeRuntimeBundleSha256: null, releases: [], error: { code: 'registry-damaged' } });
  } finally { await rm(value.root, { recursive: true, force: true }); }
});

test('verifies the staged snapshot and rejects resource limits before verification', async () => {
  const value = await fixture();
  try {
    let staged = false;
    const verifyRelease = async options => {
      assert.notEqual(options.releaseRoot, value.release); assert.match(options.releaseRoot, /staging/); staged = true;
      await writeFile(join(value.release, 'runtime', 'package.json'), '{"changed":true}');
      assert.equal(await readFile(join(options.releaseRoot, 'runtime', 'package.json'), 'utf8'), '{}');
      return value.verifyRelease(options);
    };
    const store = createConstraintPackageStore({ rootDir: value.store, getSelection: value.getSelection, verifyRelease });
    await store.importRelease({ releaseSelectionId: 'release', trustedKeysSelectionId: 'trust', confirmed: true }); assert.equal(staged, true);
    let calls = 0;
    const limited = createConstraintPackageStore({ rootDir: join(value.root, 'limited'), getSelection: value.getSelection, maxBytes: 1, verifyRelease: async options => { calls += 1; return value.verifyRelease(options); } });
    await assert.rejects(limited.importRelease({ releaseSelectionId: 'release', trustedKeysSelectionId: 'trust', confirmed: true }), error => error.code === 'resource-limit'); assert.equal(calls, 0);
  } finally { await rm(value.root, { recursive: true, force: true }); }
});

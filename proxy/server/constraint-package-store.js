import { createHash, randomUUID } from 'node:crypto';
import { copyFile, lstat, mkdir, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { verifyFormalRelease } from '../../constraint-hub/release/verify-formal-release.mjs';

const REGISTRY_SCHEMA = 'embedkit.constraint-package-store';
const MAX_TRUST_BYTES = 1024 * 1024;
const DEFAULT_MAX_FILES = 512;
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;

export class ConstraintPackageStoreError extends Error {
  constructor(code, message) { super(message); this.name = 'ConstraintPackageStoreError'; this.code = code; }
}

const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = (code, message) => { throw new ConstraintPackageStoreError(code, message); };

async function inspectRegularTree(root, { maxFiles, maxBytes }) {
  const absoluteRoot = resolve(root); let files = 0, bytes = 0;
  const walk = async (directory, depth) => {
    if (depth > 8) fail('resource-limit', 'Formal release directory depth exceeds 8');
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(directory, entry.name), info = await lstat(path);
      if (info.isSymbolicLink()) fail('unsafe-release', 'Formal release contains a symbolic link');
      if (info.isDirectory()) await walk(path, depth + 1);
      else if (info.isFile()) {
        files += 1; bytes += info.size;
        if (files > maxFiles || bytes > maxBytes) fail('resource-limit', 'Formal release exceeds the configured file or byte limit');
      } else fail('unsafe-release', 'Formal release contains an unsupported file type');
    }
  };
  const rootInfo = await lstat(absoluteRoot);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) fail('unsafe-release', 'Formal release root must be a regular directory');
  await walk(absoluteRoot, 0); return { files, bytes };
}

async function copyRegularTree(source, destination) {
  await mkdir(destination, { recursive: false });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = join(source, entry.name), to = join(destination, entry.name), info = await lstat(from);
    if (info.isSymbolicLink()) fail('unsafe-release', 'Formal release changed to a symbolic link during import');
    if (info.isDirectory()) await copyRegularTree(from, to);
    else if (info.isFile()) await copyFile(from, to, 1);
    else fail('unsafe-release', 'Formal release changed to an unsupported file type during import');
  }
}

async function atomicJson(path, value) {
  await mkdir(dirname(path), { recursive: true }); const temporary = `${path}.tmp-${process.pid}-${randomUUID()}`;
  const handle = await open(temporary, 'wx');
  try { await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8'); await handle.sync(); } finally { await handle.close(); }
  await rename(temporary, path);
}

export function createConstraintPackageStore({ rootDir, getSelection, verifyRelease = verifyFormalRelease, maxFiles = DEFAULT_MAX_FILES, maxBytes = DEFAULT_MAX_BYTES, now = () => new Date().toISOString() } = {}) {
  if (!isAbsolute(rootDir || '')) throw new Error('Constraint package store root must be absolute');
  if (typeof getSelection !== 'function') throw new Error('Constraint package store requires authorized selections');
  const root = resolve(rootDir), registryPath = join(root, 'registry.json'); let activeImport = false;
  const emptyRegistry = () => ({ schema: REGISTRY_SCHEMA, version: 1, releases: [], activeRuntimeBundleSha256: null, updatedAt: null });
  const readRegistry = async () => {
    try {
      const value = JSON.parse(await readFile(registryPath, 'utf8'));
      if (value.schema !== REGISTRY_SCHEMA || value.version !== 1 || !Array.isArray(value.releases) || value.releases.length > 8) fail('registry-damaged', 'Constraint package registry is damaged');
      return value;
    } catch (error) {
      if (error.code === 'ENOENT') return emptyRegistry();
      if (error instanceof ConstraintPackageStoreError) throw error;
      fail('registry-damaged', 'Constraint package registry cannot be read');
    }
  };
  const publicStatus = async () => {
    try {
      const registry = await readRegistry();
      return { schemaVersion: 1, state: 'ready', releaseCount: registry.releases.length, activeRuntimeBundleSha256: registry.activeRuntimeBundleSha256, releases: registry.releases.map(item => ({ packageId: item.packageId, packageVersion: item.packageVersion, runtimeBundleSha256: item.runtimeBundleSha256, rollbackRuntimeBundleSha256: item.rollbackRuntimeBundleSha256, signingKeyId: item.signingKeyId, importedAt: item.importedAt })) };
    } catch (error) { return { schemaVersion: 1, state: 'read-only-recovery', releaseCount: 0, activeRuntimeBundleSha256: null, releases: [], error: { code: error.code || 'registry-damaged' } }; }
  };
  return Object.freeze({
    status: publicStatus,
    async importRelease({ releaseSelectionId, trustedKeysSelectionId, confirmed } = {}) {
      if (!confirmed) fail('confirmation-required', 'Formal release import requires explicit confirmation');
      if (activeImport) fail('import-busy', 'Another formal release import is already running');
      activeImport = true; let stagingRoot = null, installedTarget = null, installedTrust = null;
      try {
        const release = getSelection(releaseSelectionId, 'directory'), trusted = getSelection(trustedKeysSelectionId, 'file');
        const releaseRoot = resolve(release.path), trustedPath = resolve(trusted.path), trustRelative = relative(releaseRoot, trustedPath);
        if (!(trustRelative === '..' || trustRelative.startsWith(`..${sep}`) || isAbsolute(trustRelative))) fail('unsafe-trust-root', 'Trusted keys must be selected outside the formal release directory');
        const trustedInfo = await lstat(trustedPath);
        if (!trustedInfo.isFile() || trustedInfo.isSymbolicLink() || trustedInfo.size > MAX_TRUST_BYTES) fail('unsafe-trust-root', 'Trusted keys must be a regular file no larger than 1 MiB');
        let inspected = await inspectRegularTree(releaseRoot, { maxFiles, maxBytes }); const registry = await readRegistry();
        await mkdir(join(root, 'releases'), { recursive: true }); await mkdir(join(root, 'trust'), { recursive: true }); await mkdir(join(root, 'staging'), { recursive: true });
        stagingRoot = join(root, 'staging', `import-${randomUUID()}`); await mkdir(stagingRoot, { recursive: false });
        const stagedRelease = join(stagingRoot, 'release'), stagedTrust = join(stagingRoot, 'trusted-keys.json');
        await copyRegularTree(releaseRoot, stagedRelease); await copyFile(trustedPath, stagedTrust, 1);
        inspected = await inspectRegularTree(stagedRelease, { maxFiles, maxBytes });
        const stagedTrustInfo = await lstat(stagedTrust);
        if (!stagedTrustInfo.isFile() || stagedTrustInfo.isSymbolicLink() || stagedTrustInfo.size > MAX_TRUST_BYTES) fail('unsafe-trust-root', 'Staged trusted keys must be a regular file no larger than 1 MiB');
        let verified;
        try { verified = await verifyRelease({ releaseRoot: stagedRelease, trustedKeysPath: stagedTrust, now }); }
        catch { fail('verification-failed', 'Formal release verification failed'); }
        const manifest = verified.releaseBundle?.manifest, boundary = verified.boundary;
        if (!manifest || boundary?.formalRelease !== true || boundary?.releaseProofVerified !== true || !/^[a-f0-9]{64}$/.test(manifest.runtimeBundleSha256 || '')) fail('verification-failed', 'Formal release verifier returned an invalid boundary');
        const hash = manifest.runtimeBundleSha256;
        const existing = registry.releases.find(item => item.runtimeBundleSha256 === hash);
        if (existing) return { imported: false, duplicate: true, release: existing, inspected };
        if (registry.releases.length >= 8) fail('resource-limit', 'Constraint package store already contains 8 releases');
        const trustBytes = await readFile(stagedTrust), trustHash = sha256(trustBytes), trustTarget = join(root, 'trust', `${trustHash}.json`);
        try { await copyFile(stagedTrust, trustTarget, 1); installedTrust = trustTarget; } catch (error) { if (error.code !== 'EEXIST') throw error; }
        const releaseTarget = join(root, 'releases', hash);
        await rename(stagedRelease, releaseTarget); installedTarget = releaseTarget;
        const record = { packageId: manifest.packageId, packageVersion: manifest.packageVersion, runtimeBundleSha256: hash, rollbackRuntimeBundleSha256: boundary.rollbackRuntimeBundleSha256, signingKeyId: boundary.signingKeyId, trustSha256: trustHash, relativePath: `releases/${hash}`, importedAt: now() };
        const next = { ...registry, releases: [...registry.releases, record], activeRuntimeBundleSha256: registry.activeRuntimeBundleSha256, updatedAt: now() };
        await atomicJson(registryPath, next);
        installedTarget = null; installedTrust = null;
        return { imported: true, duplicate: false, release: record, inspected };
      } catch (error) {
        if (installedTarget) await rm(installedTarget, { recursive: true, force: true }).catch(() => undefined);
        if (installedTrust) await rm(installedTrust, { force: true }).catch(() => undefined);
        if (error instanceof ConstraintPackageStoreError) throw error;
        fail('import-failed', 'Formal release import failed safely');
      } finally {
        activeImport = false;
        if (stagingRoot) await rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  });
}

import { createPublicKey, verify } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { canonicalJson, sha256 } from '../compiler/index.mjs';
import { loadConstraintRuntimeBundle } from '../runtime/package-loader.mjs';
import { validate } from '../validation/schema-validator.mjs';

const RELEASE_ENTRIES = new Set([
  'runtime',
  'rollback-runtime',
  'candidate-validation-evidence.json',
  'release-approval.json',
  'release-proof.json',
  'rollback-registry.json',
]);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function readContract(path, schemaName) {
  let value;
  try { value = JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { throw new Error(`Cannot read ${schemaName}: ${error.message}`); }
  const contract = validate(schemaName, value);
  assert(contract.valid, `${schemaName} is invalid: ${JSON.stringify(contract.errors)}`);
  return value;
}

function timestamp(value, label) {
  const result = Date.parse(value);
  assert(Number.isFinite(result), `${label} is not a valid timestamp`);
  return result;
}

export function releaseSigningPayload({ releaseBundle, evidence, approval, rollbackRegistry, signingKeyId, signedAt }) {
  return {
    schemaVersion: 1,
    packageId: releaseBundle.manifest.packageId,
    packageVersion: releaseBundle.manifest.packageVersion,
    sourcePackageSha256: releaseBundle.manifest.sourcePackageSha256,
    releaseRuntimeBundleSha256: releaseBundle.manifest.runtimeBundleSha256,
    candidateRuntimeBundleSha256: evidence.candidate.runtimeBundleSha256,
    authorityAggregateSha256: evidence.authority.aggregateSha256,
    validationEvidenceSha256: sha256(canonicalJson(evidence)),
    approvalSha256: sha256(canonicalJson(approval)),
    rollbackRegistrySha256: sha256(canonicalJson(rollbackRegistry)),
    rollbackRuntimeBundleSha256: rollbackRegistry.rollback.runtimeBundleSha256,
    signingKeyId,
    signedAt,
  };
}

export async function verifyFormalRelease({ releaseRoot, trustedKeysPath, now = () => new Date().toISOString() } = {}) {
  assert(typeof releaseRoot === 'string' && releaseRoot.trim(), 'A formal release root is required');
  assert(typeof trustedKeysPath === 'string' && trustedKeysPath.trim(), 'An external trusted key configuration is required');
  const root = resolve(releaseRoot);
  const trustedPath = resolve(trustedKeysPath);
  const trustedFromRelease = relative(root, trustedPath);
  assert(trustedFromRelease === '..' || trustedFromRelease.startsWith(`..${sep}`) || isAbsolute(trustedFromRelease), 'Trusted key configuration must be outside the formal release directory');
  const trustedStat = await lstat(trustedPath);
  assert(trustedStat.isFile() && !trustedStat.isSymbolicLink(), 'Trusted key configuration must be a regular file');
  const directoryEntries = await readdir(root, { withFileTypes: true });
  const entries = directoryEntries.map(entry => entry.name);
  for (const entry of directoryEntries) {
    assert(RELEASE_ENTRIES.has(entry.name), `Unexpected formal release entry: ${entry.name}`);
    const shouldBeDirectory = entry.name === 'runtime' || entry.name === 'rollback-runtime';
    assert(shouldBeDirectory ? entry.isDirectory() : entry.isFile(), `Formal release entry has an invalid file type: ${entry.name}`);
  }
  for (const entry of RELEASE_ENTRIES) assert(entries.includes(entry), `Missing formal release entry: ${entry}`);

  const [releaseBundle, rollbackBundle, evidence, approval, proof, rollbackRegistry, trustedKeys] = await Promise.all([
    loadConstraintRuntimeBundle(resolve(root, 'runtime')),
    loadConstraintRuntimeBundle(resolve(root, 'rollback-runtime')),
    readContract(resolve(root, 'candidate-validation-evidence.json'), 'candidate-validation-evidence.schema.json'),
    readContract(resolve(root, 'release-approval.json'), 'release-approval.schema.json'),
    readContract(resolve(root, 'release-proof.json'), 'formal-release-proof.schema.json'),
    readContract(resolve(root, 'rollback-registry.json'), 'rollback-registry.schema.json'),
    readContract(trustedPath, 'trusted-release-keys.schema.json'),
  ]);

  assert(releaseBundle.knowledgeIndex.rules.length > 0 && releaseBundle.knowledgeIndex.rules.every(rule => rule.status === 'published'), 'Formal release runtime must contain published rules only');
  assert(rollbackBundle.knowledgeIndex.rules.length > 0 && rollbackBundle.knowledgeIndex.rules.every(rule => rule.status === 'published'), 'Rollback runtime must contain published rules only');
  assert(releaseBundle.manifest.trustStatus === 'signed', 'Formal release runtime manifest must declare signed trust');
  assert(releaseBundle.manifest.signatureAlgorithm === 'Ed25519', 'Formal release runtime manifest must declare Ed25519');
  assert(evidence.decision.status === 'candidate-validated' && evidence.decision.formalRelease === false, 'Candidate validation evidence has an invalid decision boundary');
  assert(evidence.checks.software.summary.errors === 0 && evidence.checks.software.summary.warnings === 0, 'Candidate software validation baseline is not satisfied');
  assert(evidence.checks.unitTests.summary.passed >= 27 && evidence.checks.unitTests.summary.failed === 0, 'Candidate unit-test baseline is not satisfied');
  assert(evidence.checks.hardware.summary.markdown === 86 && evidence.checks.hardware.summary.pass === 68 && evidence.checks.hardware.summary.fail === 0, 'Candidate hardware validation baseline is not satisfied');

  const releaseHash = releaseBundle.manifest.runtimeBundleSha256;
  assert(approval.packageId === releaseBundle.manifest.packageId && approval.packageVersion === releaseBundle.manifest.packageVersion, 'Release approval package identity differs from the runtime');
  assert(evidence.candidate.packageId === approval.packageId && evidence.candidate.packageVersion === approval.packageVersion, 'Validated candidate package identity differs from the approved release');
  assert(evidence.candidate.ruleCount === releaseBundle.knowledgeIndex.rules.length, 'Validated candidate rule count differs from the release runtime');
  assert(evidence.candidate.sourcePackageSha256 === releaseBundle.manifest.sourcePackageSha256, 'Release runtime does not derive from the validated candidate source package');
  assert(approval.releaseRuntimeBundleSha256 === releaseHash, 'Release approval does not bind the release runtime');
  assert(approval.candidateRuntimeBundleSha256 === evidence.candidate.runtimeBundleSha256, 'Release approval does not bind the validated candidate');
  assert(approval.authorityAggregateSha256 === evidence.authority.aggregateSha256, 'Release approval does not bind the authoritative package');
  assert(rollbackRegistry.activeRuntimeBundleSha256 === releaseHash, 'Rollback registry does not bind the active release');
  assert(rollbackRegistry.rollback.packageId === rollbackBundle.manifest.packageId && rollbackRegistry.rollback.packageVersion === rollbackBundle.manifest.packageVersion, 'Rollback registry package identity differs from the rollback runtime');
  assert(rollbackRegistry.rollback.runtimeBundleSha256 === rollbackBundle.manifest.runtimeBundleSha256, 'Rollback registry does not bind the rollback runtime');
  assert(rollbackBundle.manifest.runtimeBundleSha256 !== releaseHash, 'Rollback runtime must differ from the active release');

  const current = timestamp(now(), 'Current time');
  const approvedAt = timestamp(approval.approvedAt, 'Approval time');
  const expiresAt = timestamp(approval.expiresAt, 'Approval expiry');
  const signedAt = timestamp(proof.payload.signedAt, 'Signature time');
  assert(approvedAt <= signedAt && signedAt <= current && current <= expiresAt, 'Release approval is expired or does not cover the signature time');
  assert(timestamp(rollbackRegistry.registeredAt, 'Rollback registration time') <= signedAt, 'Rollback package was registered after the release was signed');

  const duplicateKeyIds = trustedKeys.keys.map(key => key.keyId);
  assert(new Set(duplicateKeyIds).size === duplicateKeyIds.length, 'Trusted key configuration contains duplicate key IDs');
  const trustedKey = trustedKeys.keys.find(key => key.keyId === proof.payload.signingKeyId);
  assert(trustedKey && trustedKey.status === 'active', 'Release signing key is not actively trusted');
  const keyBytes = Buffer.from(trustedKey.publicKeySpkiBase64, 'base64');
  assert(`ed25519:${sha256(keyBytes)}` === trustedKey.keyId, 'Trusted signing key ID does not match its public key');
  assert(timestamp(trustedKey.notBefore, 'Key validity start') <= signedAt && current <= timestamp(trustedKey.notAfter, 'Key validity end'), 'Trusted signing key is outside its validity period');

  const expectedPayload = releaseSigningPayload({ releaseBundle, evidence, approval, rollbackRegistry, signingKeyId: trustedKey.keyId, signedAt: proof.payload.signedAt });
  assert(canonicalJson(proof.payload) === canonicalJson(expectedPayload), 'Signed release payload differs from the verified release inputs');
  assert(releaseBundle.manifest.signingKeyId === trustedKey.keyId && releaseBundle.manifest.signature === proof.signatureBase64, 'Runtime manifest signature metadata differs from the release proof');
  const publicKey = createPublicKey({ key: keyBytes, format: 'der', type: 'spki' });
  assert(publicKey.asymmetricKeyType === 'ed25519', 'Trusted release key is not Ed25519');
  const signature = Buffer.from(proof.signatureBase64, 'base64');
  assert(signature.length === 64, 'Formal release signature has an invalid Ed25519 length');
  assert(verify(null, Buffer.from(canonicalJson(proof.payload)), publicKey, signature), 'Formal release signature verification failed');

  return Object.freeze({
    releaseBundle,
    rollbackBundle,
    boundary: Object.freeze({
      mode: 'formal-release',
      readOnly: true,
      formalRelease: true,
      releaseProofVerified: true,
      signingKeyId: trustedKey.keyId,
      rollbackRuntimeBundleSha256: rollbackBundle.manifest.runtimeBundleSha256,
      publishedRuleCount: releaseBundle.knowledgeIndex.rules.length,
      totalRuleCount: releaseBundle.knowledgeIndex.rules.length,
    }),
  });
}

function parseArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    assert(['--release-root', '--trusted-keys'].includes(key) && args[index + 1], `Unknown or incomplete argument: ${key}`);
    options[key.slice(2)] = args[++index];
  }
  assert(options['release-root'] && options['trusted-keys'], 'Usage: verify-formal-release.mjs --release-root <release-root> --trusted-keys <trusted-keys.json>');
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const verified = await verifyFormalRelease({ releaseRoot: args['release-root'], trustedKeysPath: args['trusted-keys'] });
    process.stdout.write(`${JSON.stringify({ verified: true, boundary: verified.boundary }, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

import { readFile, readdir } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { canonicalJson, computeRuntimeBundleSha256, sha256 } from '../compiler/index.mjs';
import { createConstraintServiceForTesting } from './constraint-service.mjs';
import { validateRoutingProfileSemantics } from '../routing/profile-validation.mjs';
import { schema, validate } from '../validation/schema-validator.mjs';

export class ConstraintPackageLoadError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ConstraintPackageLoadError';
    this.code = 'invalid-package';
    this.details = details;
  }
}

function assert(condition, message, details = {}) {
  if (!condition) throw new ConstraintPackageLoadError(message, details);
}

function safeRuntimeName(path) {
  assert(typeof path === 'string' && /^generated\/[a-z0-9][a-z0-9._-]*\.json$/.test(path), `Unsafe runtime file path: ${path}`);
  return basename(path);
}

function deepFreeze(value, seen = new WeakSet()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) deepFreeze(child, seen);
  return Object.freeze(value);
}

export async function loadConstraintRuntimeBundle(directory) {
  const root = resolve(directory);
  let manifest;
  try { manifest = JSON.parse(await readFile(resolve(root, 'package-manifest.json'), 'utf8')); }
  catch (error) { throw new ConstraintPackageLoadError('Cannot read package manifest', { cause: error.message }); }
  const manifestContract = validate('runtime-bundle-manifest.schema.json', manifest);
  assert(manifestContract.valid, 'Runtime package manifest is incompatible', { errors: manifestContract.errors });
  assert(manifest && Array.isArray(manifest.runtimeFiles), 'Package manifest has no runtime file inventory');
  assert(typeof manifest.runtimeBundleSha256 === 'string', 'Package manifest has no runtime bundle hash');
  const runtimeNames = manifest.runtimeFiles.map(file => safeRuntimeName(file.path));
  assert(new Set(runtimeNames).size === runtimeNames.length, 'Runtime file inventory contains duplicates');
  const entries = await readdir(root);
  const expectedFiles = new Set([...runtimeNames, 'package-manifest.json', 'build-report.json']);
  for (const entry of entries) assert(expectedFiles.has(entry), `Unexpected runtime bundle entry: ${entry}`);
  const values = new Map();
  for (let index = 0; index < manifest.runtimeFiles.length; index += 1) {
    const declared = manifest.runtimeFiles[index];
    const name = runtimeNames[index];
    let content;
    try { content = await readFile(resolve(root, name)); }
    catch { throw new ConstraintPackageLoadError(`Missing runtime file: ${name}`); }
    assert(content.length === declared.byteLength, `Runtime file size mismatch: ${name}`);
    assert(sha256(content) === declared.sha256, `Runtime file hash mismatch: ${name}`);
    try { values.set(name, JSON.parse(content.toString('utf8'))); }
    catch { throw new ConstraintPackageLoadError(`Runtime file is not valid JSON: ${name}`); }
  }
  assert(computeRuntimeBundleSha256(manifest, manifest.runtimeFiles) === manifest.runtimeBundleSha256, 'Runtime bundle aggregate hash mismatch');
  for (const required of ['knowledge-index.json', 'rule-cards.json', 'relationships.json', 'routing-profile.json']) assert(values.has(required), `Missing required runtime index: ${required}`);
  const knowledgeIndex = values.get('knowledge-index.json');
  const ruleCards = values.get('rule-cards.json');
  const relationships = values.get('relationships.json');
  const profile = values.get('routing-profile.json');
  assert(validate('routing-profile.schema.json', profile).valid, 'Runtime routing profile is invalid');
  const artifactTypes = schema('artifact-evidence.schema.json').properties.type.enum;
  const semanticErrors = validateRoutingProfileSemantics(profile, artifactTypes);
  assert(!semanticErrors.length, 'Runtime routing profile semantics are invalid', { errors: semanticErrors });
  assert(Array.isArray(knowledgeIndex.rules) && Array.isArray(ruleCards.rules) && Array.isArray(relationships.rules), 'Runtime indexes are malformed');
  const ruleIds = knowledgeIndex.rules.map(rule => rule.id).sort();
  const cardIds = ruleCards.rules.map(card => card.ruleId).sort();
  const relationshipIds = relationships.rules.map(item => item.id).sort();
  assert(new Set(ruleIds).size === ruleIds.length, 'Knowledge index contains duplicate rules');
  assert(canonicalJson(ruleIds) === canonicalJson(cardIds), 'Rule cards do not match the knowledge index');
  assert(canonicalJson(ruleIds) === canonicalJson(relationshipIds), 'Relationships do not match the knowledge index');
  const known = new Set(ruleIds);
  const rulesById = new Map(knowledgeIndex.rules.map(rule => [rule.id, rule]));
  for (const rule of knowledgeIndex.rules) {
    const contract = validate('constraint-rule.schema.json', rule);
    assert(contract.valid, `Runtime rule violates its contract: ${rule.id}`, { errors: contract.errors });
  }
  for (const card of ruleCards.rules) {
    const rule = rulesById.get(card.ruleId);
    const clauses = new Map(rule.clauses.map(clause => [clause.id, clause]));
    const sourceClauses = card.sourceClauseIds.map(id => clauses.get(id));
    assert(sourceClauses.every(Boolean), `Rule card references an unknown source clause: ${card.ruleId}`);
    assert(card.sourceSha256 === sha256(canonicalJson(sourceClauses)), `Rule card source digest mismatch: ${card.ruleId}`);
    assert(card.provenanceSha256 === sha256(canonicalJson(rule.sourceLocations)), `Rule card provenance digest mismatch: ${card.ruleId}`);
    for (const key of ['title', 'severity', 'activationScope', 'priority', 'disciplines', 'platformScope', 'trust']) {
      assert(canonicalJson(card[key]) === canonicalJson(rule[key]), `Rule card field mismatch: ${card.ruleId}.${key}`);
    }
    for (const key of ['sourceClauseIds', 'requirement', 'preservedConditions', 'preservedExceptions', 'verificationSummary', 'reviewed']) {
      assert(canonicalJson(card[key]) === canonicalJson(rule.compact[key]), `Rule card compact field mismatch: ${card.ruleId}.${key}`);
    }
  }
  for (const relationship of relationships.rules) for (const key of ['requires', 'supersedes', 'conflictsWith']) {
    assert(Array.isArray(relationship[key]) && relationship[key].every(id => known.has(id)), `Relationship ${relationship.id}.${key} has an unknown rule`);
    assert(canonicalJson(relationship[key]) === canonicalJson(rulesById.get(relationship.id)[key]), `Relationship index differs from rule ${relationship.id}.${key}`);
  }
  return deepFreeze({ manifest, knowledgeIndex, ruleCards, relationships, routingProfile: profile, verified: true });
}

function createServiceFromVerifiedBundle(bundle, options = {}) {
  return createConstraintServiceForTesting({
    ...options,
    manifest: bundle.manifest,
    knowledgeIndex: bundle.knowledgeIndex,
    ruleCards: bundle.ruleCards,
    routingProfile: bundle.routingProfile,
  });
}

export async function createConstraintServiceFromRuntimeBundle(directory, options = {}) {
  const bundle = await loadConstraintRuntimeBundle(directory);
  return createServiceFromVerifiedBundle(bundle, options);
}

export function createPackageRuntimeManager({ serviceOptions = {} } = {}) {
  const candidates = new WeakSet();
  let active = null;
  let previous = null;
  return Object.freeze({
    async loadCandidate(directory) {
      const bundle = await loadConstraintRuntimeBundle(directory);
      const candidate = Object.freeze({ bundle, loadedAt: new Date().toISOString() });
      candidates.add(candidate);
      return candidate;
    },
    activate(candidate) {
      if (!candidate || !candidates.has(candidate)) throw new ConstraintPackageLoadError('Candidate was not produced by this runtime manager');
      if (active?.manifest.runtimeBundleSha256 === candidate.bundle.manifest.runtimeBundleSha256) return this.status();
      previous = active;
      active = candidate.bundle;
      candidates.delete(candidate);
      return this.status();
    },
    async activateDirectory(directory) {
      const candidate = await this.loadCandidate(directory);
      return this.activate(candidate);
    },
    createService(options = {}) {
      if (!active) throw new ConstraintPackageLoadError('No verified constraint package is active');
      return createServiceFromVerifiedBundle(active, { ...serviceOptions, ...options });
    },
    rollback() {
      if (!previous) throw new ConstraintPackageLoadError('No previous verified constraint package is available');
      const next = previous;
      previous = active;
      active = next;
      return this.status();
    },
    status() {
      return active ? Object.freeze({ active: true, packageId: active.manifest.packageId, packageVersion: active.manifest.packageVersion, runtimeBundleSha256: active.manifest.runtimeBundleSha256, previousRuntimeBundleSha256: previous?.manifest.runtimeBundleSha256 || null }) : Object.freeze({ active: false });
    },
  });
}

import { readFile, readdir } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { canonicalJson, computeRuntimeBundleSha256, sha256 } from '../compiler/index.mjs';
import { createConstraintService } from './constraint-service.mjs';
import { validate } from '../validation/schema-validator.mjs';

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

export async function loadConstraintRuntimeBundle(directory) {
  const root = resolve(directory);
  let manifest;
  try { manifest = JSON.parse(await readFile(resolve(root, 'package-manifest.json'), 'utf8')); }
  catch (error) { throw new ConstraintPackageLoadError('Cannot read package manifest', { cause: error.message }); }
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
  assert(Array.isArray(knowledgeIndex.rules) && Array.isArray(ruleCards.rules) && Array.isArray(relationships.rules), 'Runtime indexes are malformed');
  const ruleIds = knowledgeIndex.rules.map(rule => rule.id).sort();
  const cardIds = ruleCards.rules.map(card => card.ruleId).sort();
  const relationshipIds = relationships.rules.map(item => item.id).sort();
  assert(new Set(ruleIds).size === ruleIds.length, 'Knowledge index contains duplicate rules');
  assert(canonicalJson(ruleIds) === canonicalJson(cardIds), 'Rule cards do not match the knowledge index');
  assert(canonicalJson(ruleIds) === canonicalJson(relationshipIds), 'Relationships do not match the knowledge index');
  const known = new Set(ruleIds);
  for (const relationship of relationships.rules) for (const key of ['requires', 'supersedes', 'conflictsWith']) {
    assert(Array.isArray(relationship[key]) && relationship[key].every(id => known.has(id)), `Relationship ${relationship.id}.${key} has an unknown rule`);
  }
  return Object.freeze({ manifest, knowledgeIndex, ruleCards, relationships, routingProfile: profile, verified: true });
}

export async function createConstraintServiceFromRuntimeBundle(directory, options = {}) {
  const bundle = await loadConstraintRuntimeBundle(directory);
  return createConstraintService({
    ...options,
    manifest: bundle.manifest,
    knowledgeIndex: bundle.knowledgeIndex,
    ruleCards: bundle.ruleCards,
    routingProfile: bundle.routingProfile,
  });
}

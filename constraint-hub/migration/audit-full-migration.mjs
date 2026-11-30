#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inventoryDirectory, normalizeText } from '../compiler/index.mjs';
import { readMigrationMap } from './build-representative.mjs';

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const defaultBaselinePath = resolve(moduleDirectory, 'authoritative-baseline.json');
const defaultFullMapPath = resolve(moduleDirectory, 'full-rule-map.json');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function safeAuthorityPath(root, path) {
  assert(typeof path === 'string' && path.length > 0 && !isAbsolute(path) && !/^[a-zA-Z]:[\\/]/.test(path), `Unsafe authority path: ${path}`);
  const target = resolve(root, ...path.replaceAll('\\', '/').split('/'));
  const fromRoot = relative(root, target);
  assert(fromRoot && !fromRoot.startsWith('..') && !isAbsolute(fromRoot), `Authority path escapes package root: ${path}`);
  return target;
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

function matchesSimpleGlob(path, pattern) {
  const match = pattern.match(/^([^*]+)\/\*\.([a-z0-9]+)$/i);
  if (!match) return path === pattern;
  const prefix = `${match[1]}/`;
  const remainder = path.startsWith(prefix) ? path.slice(prefix.length) : '';
  return Boolean(remainder) && !remainder.includes('/') && remainder.endsWith(`.${match[2]}`);
}

function classifyFiles(files, manifest, ownedPaths) {
  const normativeExact = new Set(manifest.normative_files || []);
  const normativeGlobs = manifest.normative_globs || [];
  const nonNormativeGlobs = manifest.non_normative_globs || [];
  const classifications = files.map(file => {
    const normative = normativeExact.has(file.path) || normativeGlobs.some(pattern => matchesSimpleGlob(file.path, pattern));
    const nonNormative = nonNormativeGlobs.some(pattern => matchesSimpleGlob(file.path, pattern));
    assert(!(normative && nonNormative), `File is both normative and non-normative: ${file.path}`);
    return {
      path: file.path,
      classification: normative ? 'normative-source' : nonNormative ? 'non-normative-reference' : 'support-and-validation',
      ownershipDeclared: ownedPaths.has(file.path),
    };
  });
  return classifications;
}

export async function auditFullMigration({
  authorityRoot,
  baselinePath = defaultBaselinePath,
  representativeMapPath = defaultFullMapPath,
} = {}) {
  assert(typeof authorityRoot === 'string' && authorityRoot.trim(), 'An authoritative constraint root is required');
  const root = resolve(authorityRoot);
  const [inventory, baseline, packageManifest, migration, representativeMap] = await Promise.all([
    inventoryDirectory(root),
    readJson(resolve(baselinePath)),
    readJson(resolve(root, 'constraints_manifest.json')),
    readJson(resolve(root, 'references/rule_migration.json')),
    readMigrationMap(resolve(representativeMapPath)),
  ]);

  assert(inventory.fileCount === baseline.fileCount, `Authoritative file count changed: expected ${baseline.fileCount}, got ${inventory.fileCount}`);
  assert(inventory.markdownCount === baseline.markdownCount, `Authoritative Markdown count changed: expected ${baseline.markdownCount}, got ${inventory.markdownCount}`);
  assert(inventory.aggregateSha256 === baseline.aggregateSha256, 'Authoritative package aggregate hash changed; review and re-baseline before migration');
  assert(representativeMap.baselineAggregateSha256 === baseline.aggregateSha256, 'Representative map is not bound to the authoritative baseline');
  assert(packageManifest.package_version === migration.package_version, 'Package manifest and migration registry versions differ');

  const inventoryByPath = new Map(inventory.files.map(file => [file.path, file]));
  const ownership = migration.file_ownership || [];
  const ownedPaths = new Set();
  for (const item of ownership) {
    assert(typeof item.path === 'string' && inventoryByPath.has(item.path), `Declared authority file is missing: ${item.path}`);
    assert(!ownedPaths.has(item.path), `Duplicate file ownership declaration: ${item.path}`);
    ownedPaths.add(item.path);
  }

  const activeRules = migration.active_rules || [];
  const ruleIds = new Set();
  const anchors = [];
  for (const rule of activeRules) {
    assert(typeof rule.id === 'string' && new RegExp(packageManifest.rule_id_pattern).test(rule.id), `Invalid active rule ID: ${rule.id}`);
    assert(!ruleIds.has(rule.id), `Duplicate active rule ID: ${rule.id}`);
    ruleIds.add(rule.id);
    assert(inventoryByPath.has(rule.authority_file), `${rule.id}: authority file is absent: ${rule.authority_file}`);
    const text = normalizeText(await readFile(safeAuthorityPath(root, rule.authority_file), 'utf8'));
    const anchorMatches = [...text.matchAll(new RegExp(`<a\\s+id=["']${rule.id}["']\\s*><\\/a>`, 'g'))];
    assert(anchorMatches.length === 1, `${rule.id}: expected exactly one explicit anchor in ${rule.authority_file}, got ${anchorMatches.length}`);
    const following = text.slice(anchorMatches[0].index + anchorMatches[0][0].length);
    const heading = following.match(/^\s*#{1,6}\s+([^\r\n]+)/)?.[1]?.trim();
    const mappedHeading = (representativeMap.rules || []).find(item => item.id === rule.id)?.heading;
    assert(heading && (heading.includes(rule.id) || heading === mappedHeading), `${rule.id}: anchor is not followed by its reviewed rule heading`);
    anchors.push({ id: rule.id, authorityFile: rule.authority_file, heading });
  }

  if (packageManifest.require_no_planned_rules) assert((migration.planned_rules || []).length === 0, 'Planned rules are forbidden by the package manifest');
  if (packageManifest.require_duplicate_candidates_resolved) {
    const unresolved = (migration.duplicate_candidates || []).filter(item => item.status !== 'implemented');
    assert(unresolved.length === 0, `Unresolved duplicate candidates: ${unresolved.map(item => item.topic).join(', ')}`);
  }

  const migratedIds = new Set();
  for (const rule of representativeMap.rules || []) {
    assert(ruleIds.has(rule.id), `Representative rule is not active in the authority registry: ${rule.id}`);
    assert(!migratedIds.has(rule.id), `Duplicate representative rule: ${rule.id}`);
    migratedIds.add(rule.id);
    const authority = activeRules.find(item => item.id === rule.id);
    assert(authority.authority_file === rule.sourcePath, `${rule.id}: representative source differs from authority registry`);
    assert(inventoryByPath.get(rule.sourcePath)?.sha256 === rule.sourceSha256, `${rule.id}: representative source hash differs from the authoritative package`);
  }

  const remainingRules = activeRules.filter(rule => !migratedIds.has(rule.id)).map(rule => ({
    id: rule.id,
    authorityFile: rule.authority_file,
    introducedVersion: rule.introduced_version,
  }));
  const fileClassifications = classifyFiles(inventory.files, packageManifest, ownedPaths);
  const classificationCounts = Object.fromEntries(['normative-source', 'non-normative-reference', 'support-and-validation'].map(name => [name, fileClassifications.filter(item => item.classification === name).length]));
  const remainingByAuthorityFile = Object.fromEntries([...new Set(remainingRules.map(rule => rule.authorityFile))].sort().map(path => [path, remainingRules.filter(rule => rule.authorityFile === path).map(rule => rule.id)]));

  return {
    schemaVersion: 1,
    authority: {
      packageVersion: packageManifest.package_version,
      fileCount: inventory.fileCount,
      markdownCount: inventory.markdownCount,
      aggregateSha256: inventory.aggregateSha256,
    },
    coverage: {
      activeRuleCount: activeRules.length,
      mappedRuleCount: migratedIds.size,
      remainingRuleCount: remainingRules.length,
      stableAnchorCount: anchors.length,
      declaredAuthorityFileCount: ownedPaths.size,
      classificationCounts,
      remainingByAuthorityFile,
    },
    gates: {
      baselineVerified: true,
      registryVerified: true,
      anchorsVerified: true,
      duplicateTopicsResolved: true,
      fullRuleMappingComplete: remainingRules.length === 0,
      formalReleaseReady: false,
    },
    remainingRules,
    fileClassifications,
    releaseBlockers: [
      ...(remainingRules.length ? [`${remainingRules.length} active rules have not been structurally mapped`] : []),
      'Full routing review and response-budget review are not yet complete',
      'Software and hardware regressions have not been executed against a full runtime candidate',
      'A signed release and explicit release approval do not yet exist',
    ],
  };
}

function parseArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    assert(['--root', '--baseline', '--representative-map'].includes(key) && args[index + 1], `Unknown or incomplete argument: ${key}`);
    options[key.slice(2)] = args[++index];
  }
  assert(options.root, 'Usage: audit-full-migration.mjs --root <authoritative-package> [--baseline <file> --representative-map <file>]');
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const report = await auditFullMigration({ authorityRoot: args.root, baselinePath: args.baseline, representativeMapPath: args['representative-map'] });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

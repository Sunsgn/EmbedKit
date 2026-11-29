#!/usr/bin/env node
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  canonicalJson,
  compileKnowledgePackage,
  extractAnchoredSection,
  inventoryDirectory,
  normalizeRelativePath,
  normalizeText,
  sha256,
} from '../compiler/index.mjs';
import { createConstraintServiceForTesting } from '../runtime/constraint-service.mjs';

const moduleDir = dirname(fileURLToPath(import.meta.url));
const defaults = {
  baselinePath: resolve(moduleDir, 'authoritative-baseline.json'),
  mapPath: resolve(moduleDir, 'representative-map.json'),
  manifestPath: resolve(moduleDir, '../manifest.json'),
};

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function safeRelativePath(value) {
  assert(typeof value === 'string' && value.length > 0 && !isAbsolute(value) && !/^[a-zA-Z]:[\\/]/.test(value), `Unsafe relative path: ${value}`);
  const normalized = normalizeRelativePath(value);
  assert(!normalized.split('/').includes('..') && !normalized.includes('\0'), `Unsafe relative path: ${value}`);
  return normalized;
}

function inside(root, relativePath) {
  const target = resolve(root, ...safeRelativePath(relativePath).split('/'));
  const rel = relative(resolve(root), target);
  assert(rel && !rel.startsWith('..') && !isAbsolute(rel), `Path escapes root: ${relativePath}`);
  return target;
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

export async function readMigrationMap(path, seen = new Set()) {
  const currentPath = resolve(path);
  assert(!seen.has(currentPath), `Migration map inheritance cycle: ${currentPath}`);
  seen.add(currentPath);
  const current = await readJson(currentPath);
  if (!current.extends) return current;
  const extendsPath = safeRelativePath(current.extends);
  const basePath = resolve(dirname(currentPath), ...extendsPath.split('/'));
  const relativeBase = relative(dirname(currentPath), basePath);
  assert(relativeBase && !relativeBase.startsWith('..') && !isAbsolute(relativeBase), `Migration map extends outside its directory: ${current.extends}`);
  const base = await readMigrationMap(basePath, seen);
  assert(base.baselineAggregateSha256 === current.baselineAggregateSha256, 'Inherited migration maps target different authoritative baselines');
  const rules = [...(base.rules || []), ...(current.rules || [])];
  assert(new Set(rules.map(rule => rule.id)).size === rules.length, 'Inherited migration map contains duplicate rule IDs');
  return {
    ...base,
    ...current,
    rules,
    reviewCases: [...(base.reviewCases || []), ...(current.reviewCases || [])],
    referenceOnly: current.referenceOnly || base.referenceOnly || [],
  };
}

async function requireEmptyDirectory(path) {
  await mkdir(path, { recursive: true });
  assert((await readdir(path)).length === 0, `Output directory must be empty: ${path}`);
}

export async function buildRepresentativeCandidate({
  authorityRoot,
  outputDir,
  baselinePath = defaults.baselinePath,
  mapPath = defaults.mapPath,
  manifestPath = defaults.manifestPath,
}) {
  const root = resolve(authorityRoot);
  const output = resolve(outputDir);
  const outputFromRoot = relative(root, output);
  assert(outputFromRoot && (outputFromRoot === '..' || outputFromRoot.startsWith(`..${sep}`) || isAbsolute(outputFromRoot)), 'Candidate output must be outside the authoritative source directory');
  await requireEmptyDirectory(output);
  const [baseline, map, inventory] = await Promise.all([
    readJson(resolve(baselinePath)),
    readMigrationMap(resolve(mapPath)),
    inventoryDirectory(root),
  ]);
  assert(inventory.fileCount === baseline.fileCount, `Authoritative file count changed: expected ${baseline.fileCount}, got ${inventory.fileCount}`);
  assert(inventory.markdownCount === baseline.markdownCount, `Authoritative Markdown count changed: expected ${baseline.markdownCount}, got ${inventory.markdownCount}`);
  assert(inventory.aggregateSha256 === baseline.aggregateSha256, 'Authoritative package aggregate hash changed; review and re-baseline before migration');
  assert(map.baselineAggregateSha256 === baseline.aggregateSha256, 'Representative map is not bound to the authoritative baseline');

  const inventoryByPath = new Map(inventory.files.map(file => [file.path, file]));
  const baselineByPath = new Map(baseline.representativeFiles.map(file => [file.path, file]));
  const sourceDir = resolve(output, 'source');
  const references = new Map();
  for (const item of [...map.rules, ...map.referenceOnly]) {
    const path = safeRelativePath(item.sourcePath || item.path);
    if (references.has(path)) continue;
    const actual = inventoryByPath.get(path);
    const declared = baselineByPath.get(path);
    assert(actual && declared, `Representative source is absent from the baseline: ${path}`);
    assert(actual.sha256 === declared.sha256, `Representative source digest changed: ${path}`);
    const content = normalizeText(await readFile(inside(root, path), 'utf8'));
    assert(sha256(content) === actual.sha256, `Representative source requires line-ending normalization review: ${path}`);
    references.set(path, { content, sha256: actual.sha256, classification: declared.classification });
    const destination = inside(sourceDir, `references/${path}`);
    await mkdir(dirname(destination), { recursive: true });
    await cp(inside(root, path), destination, { errorOnExist: true, force: false });
  }

  const generatedRules = [];
  for (const mapped of map.rules) {
    const sourcePath = safeRelativePath(mapped.sourcePath);
    const source = references.get(sourcePath);
    assert(source.sha256 === mapped.sourceSha256, `${mapped.id}: reviewed source digest differs from the representative map`);
    const section = extractAnchoredSection(source.content, mapped);
    assert(!section.error, `${mapped.id}: ${section.error}`);
    assert(section.heading === mapped.heading, `${mapped.id}: reviewed heading changed`);
    assert(sha256(section.quote) === mapped.quoteSha256, `${mapped.id}: reviewed source quote changed`);
    const referencePath = `references/${sourcePath}`;
    const rule = {
      schemaVersion: 2,
      id: mapped.id,
      title: mapped.heading.replace(/^\d+(?:\.\d+)*\.?\s+/, ''),
      type: mapped.type,
      severity: mapped.severity,
      activationScope: mapped.activationScope,
      priority: mapped.priority,
      trust: 'authoritative',
      status: 'candidate',
      disciplines: mapped.disciplines,
      triggers: mapped.triggers,
      appliesTo: mapped.appliesTo,
      excludes: mapped.excludes,
      platformScope: mapped.platformScope,
      clauses: [{ id: `${mapped.id}-source`, text: section.quote }],
      compact: {
        sourceClauseIds: [`${mapped.id}-source`],
        requirement: mapped.requirement,
        preservedConditions: mapped.preservedConditions,
        preservedExceptions: mapped.preservedExceptions,
        verificationSummary: mapped.verificationSummary,
        reviewed: true,
      },
      verification: mapped.verification,
      requires: mapped.requires,
      supersedes: [],
      conflictsWith: [],
      evidenceLevel: mapped.evidenceLevel,
      sourceReferences: [referencePath],
      sourceLocations: [{
        path: referencePath,
        anchor: mapped.anchor,
        heading: mapped.heading,
        sourceSha256: source.sha256,
        quoteSha256: mapped.quoteSha256,
      }],
      introducedIn: mapped.introducedIn || '0.3.0-alpha.1',
    };
    generatedRules.push(rule);
    const rulePath = inside(sourceDir, `rules/${mapped.id}.json`);
    await mkdir(dirname(rulePath), { recursive: true });
    await writeFile(rulePath, canonicalJson(rule, true), 'utf8');
  }

  const runtimeDir = resolve(output, 'runtime');
  const compiled = await compileKnowledgePackage({ sourceDir, manifestPath: resolve(manifestPath), outputDir: runtimeDir });
  const previewKnowledgeIndex = {
    ...compiled.generated['knowledge-index.json'],
    rules: compiled.generated['knowledge-index.json'].rules.map(rule => ({ ...rule, status: 'published' })),
  };
  let sessionSequence = 0;
  const previewService = createConstraintServiceForTesting({
    manifest: compiled.manifest,
    knowledgeIndex: previewKnowledgeIndex,
    ruleCards: compiled.generated['rule-cards.json'],
    createId: () => `migration-preview-${++sessionSequence}`,
  });
  const routingReview = [];
  for (const reviewCase of map.reviewCases || []) {
    const routed = previewService.beginTask(reviewCase.request);
    for (const ruleId of reviewCase.expectedIncludes) assert(routed.matchedRuleIds.includes(ruleId), `${reviewCase.id}: expected routed rule is missing: ${ruleId}`);
    for (const ruleId of reviewCase.expectedExcludes) assert(!routed.matchedRuleIds.includes(ruleId), `${reviewCase.id}: unrelated rule was routed: ${ruleId}`);
    routingReview.push({ id: reviewCase.id, matchedRuleIds: routed.matchedRuleIds, passed: true });
    previewService.closeTask({ sessionId: routed.sessionId });
  }
  const report = {
    schemaVersion: 1,
    baseline: {
      fileCount: inventory.fileCount,
      markdownCount: inventory.markdownCount,
      aggregateSha256: inventory.aggregateSha256,
    },
    candidate: {
      ruleCount: generatedRules.length,
      ruleIds: generatedRules.map(rule => rule.id),
      referenceOnly: map.referenceOnly,
      sourcePackageSha256: compiled.report.sourcePackageSha256,
      runtimeBundleSha256: compiled.report.runtimeBundleSha256,
      publishedRuleCount: 0,
      prospectiveGlobalBlockingRuleCount: compiled.report.mandatoryRuleCount,
      l0PreviewBytes: compiled.report.l0ResponseBytes,
      routingReview,
    },
  };
  await writeFile(resolve(output, 'migration-report.json'), canonicalJson(report, true), 'utf8');
  return report;
}

function parseArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    assert(['--root', '--output', '--baseline', '--map', '--manifest'].includes(key) && args[index + 1], `Unknown or incomplete argument: ${key}`);
    options[key.slice(2)] = args[++index];
  }
  assert(options.root && options.output, 'Usage: build-representative.mjs --root <authoritative-dir> --output <empty-candidate-dir> [--baseline <file> --map <file> --manifest <file>]');
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const report = await buildRepresentativeCandidate({
      authorityRoot: args.root,
      outputDir: args.output,
      baselinePath: args.baseline,
      mapPath: args.map,
      manifestPath: args.manifest,
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

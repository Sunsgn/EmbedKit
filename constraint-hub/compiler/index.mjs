import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { routingProfile } from '../routing/profile.mjs';

const RULE_ID = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/;
const LESSON_ID = /^LESSON-[A-Z0-9]+-[0-9]{3,}$/;
const TRUST = new Set(['authoritative', 'maintainer-reviewed', 'verified-evidence', 'ai-proposed', 'imported-unverified']);
const PUBLISHABLE_TRUST = new Set(['authoritative', 'maintainer-reviewed']);
const RULE_TYPES = new Set(['mandatory', 'workflow', 'lesson', 'guidance']);
const SEVERITIES = new Set(['blocking', 'required', 'recommended', 'informational']);
const ACTIVATION_SCOPES = new Set(['global', 'matched-task', 'dependency-only']);
const STATUSES = new Set(['draft', 'candidate', 'published', 'deprecated']);
const EVIDENCE_LEVELS = new Set(['opinion', 'documented', 'tested', 'verified']);
const LESSON_EVIDENCE_LEVELS = new Set(['candidate', 'documented', 'tested', 'verified']);
const MAX_SOURCE_FILES = 10_000;
const MAX_SOURCE_FILE_BYTES = 2 * 1024 * 1024;
const compareText = (left, right) => left < right ? -1 : left > right ? 1 : 0;

export class ConstraintCompileError extends Error {
  constructor(message, details = []) {
    super(message);
    this.name = 'ConstraintCompileError';
    this.details = details;
  }
}

export function normalizeText(value) {
  return String(value).replace(/\r\n?/g, '\n');
}

export function normalizeRelativePath(value) {
  return value.split(sep).join('/').replace(/^\.\//, '');
}

export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalize(value[key])]));
  }
  return value;
}

export function canonicalJson(value, pretty = false) {
  return `${JSON.stringify(canonicalize(value), null, pretty ? 2 : 0)}${pretty ? '\n' : ''}`;
}

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function computeRuntimeBundleSha256(manifest, runtimeFiles) {
  return sha256(canonicalJson({
    packageId: manifest.packageId,
    packageVersion: manifest.packageVersion,
    mcpProtocolVersion: manifest.mcpProtocolVersion,
    compilerVersion: manifest.compilerVersion,
    files: runtimeFiles.map(({ path, byteLength, sha256: digest }) => ({ path, byteLength, sha256: digest })).sort((a, b) => compareText(a.path, b.path)),
  }));
}

function assert(condition, message, errors) {
  if (!condition) errors.push(message);
}

function isString(value, maxLength = 20_000) {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength;
}

function isStringList(value, maxItems = 200, maxLength = 2_000) {
  return Array.isArray(value) && value.length <= maxItems && value.every(item => typeof item === 'string' && item.length <= maxLength);
}

function hasUniqueStrings(value) {
  return new Set(value).size === value.length;
}

function validateRelativeOrHttpsReference(value) {
  if (value.startsWith('https://')) return true;
  return !isAbsolute(value) && !/^[a-zA-Z]:[\\/]/.test(value) && !value.includes('\0') && !value.split(/[\\/]/).includes('..');
}

export function extractAnchoredSection(content, location) {
  const marker = `<a id="${location.anchor}"></a>`;
  const start = content.indexOf(marker);
  if (start < 0) return { error: `anchor ${location.anchor} was not found` };
  const afterMarker = content.slice(start + marker.length);
  const headingMatch = afterMarker.match(/^\s*\n(#{1,6})\s+([^\n]+)\n?/);
  if (!headingMatch) return { error: `anchor ${location.anchor} is not followed by a Markdown heading` };
  const heading = headingMatch[2].trim();
  const level = headingMatch[1].length;
  const bodyStart = start + marker.length + headingMatch.index + headingMatch[0].length;
  const nextHeading = new RegExp(`^#{1,${level}}\\s+`, 'm');
  const next = content.slice(bodyStart).search(nextHeading);
  const end = next < 0 ? content.length : bodyStart + next;
  return { heading, quote: content.slice(start, end).trimEnd() };
}

function validateRule(rule, file) {
  const errors = [];
  assert(rule && typeof rule === 'object' && !Array.isArray(rule), `${file}: rule must be an object`, errors);
  if (errors.length) return errors;
  assert(rule.schemaVersion === 2, `${file}: schemaVersion must be 2`, errors);
  assert(RULE_ID.test(rule.id || ''), `${file}: invalid rule id`, errors);
  assert(isString(rule.title, 300), `${file}: title is required`, errors);
  assert(RULE_TYPES.has(rule.type), `${file}: invalid rule type`, errors);
  assert(SEVERITIES.has(rule.severity), `${file}: invalid severity`, errors);
  assert(ACTIVATION_SCOPES.has(rule.activationScope), `${file}: invalid activationScope`, errors);
  assert(rule.activationScope !== 'global' || rule.severity === 'blocking', `${file}: global rules must be blocking`, errors);
  assert(Number.isInteger(rule.priority) && rule.priority >= 0 && rule.priority <= 10_000, `${file}: priority must be an integer from 0 to 10000`, errors);
  assert(TRUST.has(rule.trust), `${file}: invalid trust`, errors);
  assert(STATUSES.has(rule.status), `${file}: invalid status`, errors);

  for (const key of ['disciplines', 'triggers', 'appliesTo', 'excludes', 'platformScope', 'verification', 'requires', 'supersedes', 'conflictsWith', 'sourceReferences']) {
    assert(isStringList(rule[key]), `${file}: ${key} must be a bounded string array`, errors);
    if (Array.isArray(rule[key])) assert(hasUniqueStrings(rule[key]), `${file}: ${key} contains duplicates`, errors);
  }
  for (const key of ['requires', 'supersedes', 'conflictsWith']) {
    if (Array.isArray(rule[key])) assert(rule[key].every(id => RULE_ID.test(id)), `${file}: ${key} contains an invalid rule id`, errors);
  }
  if (Array.isArray(rule.sourceReferences)) {
    assert(rule.sourceReferences.every(validateRelativeOrHttpsReference), `${file}: sourceReferences must use HTTPS or safe relative paths`, errors);
  }
  assert(Array.isArray(rule.sourceLocations) && rule.sourceLocations.length <= 200, `${file}: sourceLocations must be a bounded array`, errors);
  if (Array.isArray(rule.sourceLocations)) {
    const locationKeys = new Set();
    for (const location of rule.sourceLocations) {
      const valid = location && typeof location === 'object' && !Array.isArray(location)
        && validateRelativeOrHttpsReference(location.path || '') && !String(location.path || '').startsWith('https://')
        && RULE_ID.test(location.anchor || '') && isString(location.heading, 500)
        && /^[a-f0-9]{64}$/.test(location.sourceSha256 || '') && /^[a-f0-9]{64}$/.test(location.quoteSha256 || '');
      assert(valid, `${file}: sourceLocations contains an invalid location`, errors);
      if (valid) {
        const key = `${normalizeRelativePath(location.path)}#${location.anchor}`;
        assert(!locationKeys.has(key), `${file}: sourceLocations contains duplicate ${key}`, errors);
        locationKeys.add(key);
      }
    }
  }
  assert(EVIDENCE_LEVELS.has(rule.evidenceLevel), `${file}: invalid evidenceLevel`, errors);
  assert(isString(rule.introducedIn, 100), `${file}: introducedIn is required`, errors);

  assert(Array.isArray(rule.clauses) && rule.clauses.length > 0 && rule.clauses.length <= 200, `${file}: clauses must contain 1..200 entries`, errors);
  const clauseIds = new Set();
  if (Array.isArray(rule.clauses)) {
    for (const clause of rule.clauses) {
      assert(clause && typeof clause === 'object' && isString(clause.id, 200) && isString(clause.text), `${file}: each clause needs bounded id and text`, errors);
      if (clause?.id) {
        assert(!clauseIds.has(clause.id), `${file}: duplicate clause id ${clause.id}`, errors);
        clauseIds.add(clause.id);
      }
    }
  }

  const compact = rule.compact;
  assert(compact && typeof compact === 'object' && !Array.isArray(compact), `${file}: compact rule card is required`, errors);
  if (compact && typeof compact === 'object') {
    assert(isStringList(compact.sourceClauseIds) && compact.sourceClauseIds.length > 0, `${file}: compact.sourceClauseIds is required`, errors);
    assert(isString(compact.requirement, 4_000), `${file}: compact.requirement is required`, errors);
    for (const key of ['preservedConditions', 'preservedExceptions', 'verificationSummary']) {
      assert(isStringList(compact[key]), `${file}: compact.${key} must be a bounded string array`, errors);
    }
    assert(typeof compact.reviewed === 'boolean', `${file}: compact.reviewed must be boolean`, errors);
    if (Array.isArray(compact.sourceClauseIds)) {
      assert(compact.sourceClauseIds.every(id => clauseIds.has(id)), `${file}: compact card references an unknown clause`, errors);
    }
  }

  if (rule.status === 'published') {
    assert(PUBLISHABLE_TRUST.has(rule.trust), `${file}: published rule requires authoritative or maintainer-reviewed trust`, errors);
    assert(compact?.reviewed === true, `${file}: published rule requires a reviewed compact card`, errors);
  }
  if (['blocking', 'required'].includes(rule.severity)) {
    assert(!['ai-proposed', 'imported-unverified'].includes(rule.trust), `${file}: ${rule.severity} rule cannot use unreviewed trust`, errors);
  }
  if (rule.id) {
    assert(!rule.requires?.includes(rule.id), `${file}: rule cannot require itself`, errors);
    assert(!rule.supersedes?.includes(rule.id), `${file}: rule cannot supersede itself`, errors);
    assert(!rule.conflictsWith?.includes(rule.id), `${file}: rule cannot conflict with itself`, errors);
  }
  return errors;
}

function validateLesson(lesson, file) {
  const errors = [];
  assert(lesson && typeof lesson === 'object' && !Array.isArray(lesson), `${file}: lesson must be an object`, errors);
  if (errors.length) return errors;
  assert(lesson.schemaVersion === 1, `${file}: schemaVersion must be 1`, errors);
  assert(LESSON_ID.test(lesson.id || ''), `${file}: invalid lesson id`, errors);
  assert(isString(lesson.title, 300), `${file}: title is required`, errors);
  assert(TRUST.has(lesson.trust), `${file}: invalid trust`, errors);
  for (const key of ['triggers', 'scope', 'symptoms', 'rootCauses', 'incorrectApproaches', 'recommendedApproaches', 'verification', 'sourceRuleIds']) {
    assert(isStringList(lesson[key]), `${file}: ${key} must be a bounded string array`, errors);
  }
  assert(LESSON_EVIDENCE_LEVELS.has(lesson.evidenceLevel), `${file}: invalid evidenceLevel`, errors);
  assert(typeof lesson.sanitized === 'boolean', `${file}: sanitized must be boolean`, errors);
  assert(STATUSES.has(lesson.status), `${file}: invalid status`, errors);
  if (lesson.status === 'published') {
    assert(lesson.sanitized === true, `${file}: published lesson must be sanitized`, errors);
    assert(PUBLISHABLE_TRUST.has(lesson.trust) || lesson.trust === 'verified-evidence', `${file}: published lesson has insufficient trust`, errors);
  }
  return errors;
}

function validateManifest(manifest) {
  const errors = [];
  assert(manifest && typeof manifest === 'object' && !Array.isArray(manifest), 'manifest must be an object', errors);
  if (errors.length) return errors;
  assert(/^[a-z0-9][a-z0-9._-]+$/.test(manifest.packageId || ''), 'manifest.packageId is invalid', errors);
  for (const key of ['packageVersion', 'compilerVersion']) assert(isString(manifest[key], 100), `manifest.${key} is required`, errors);
  for (const key of ['manifestSchemaVersion', 'ruleSchemaVersion', 'lessonSchemaVersion', 'taskContextSchemaVersion', 'taskPlanSchemaVersion', 'mcpProtocolVersion']) {
    assert(Number.isInteger(manifest[key]) && manifest[key] >= 1, `manifest.${key} must be a positive integer`, errors);
  }
  assert(['untrusted-local', 'signed'].includes(manifest.trustStatus), 'manifest.trustStatus is invalid', errors);
  assert(manifest.trustStatus !== 'signed', 'signed packages require the future release signer and are not supported by this internal compiler', errors);
  assert(manifest.budgets && typeof manifest.budgets === 'object', 'manifest.budgets is required', errors);
  for (const profile of ['economy', 'standard', 'extended']) {
    const budget = manifest.budgets?.[profile];
    assert(budget && typeof budget === 'object', `manifest.budgets.${profile} is required`, errors);
    for (const key of ['singleResponseBytes', 'sessionBytes', 'maxRulesPerResponse', 'maxCursorBytes', 'maxErrorBytes']) {
      assert(Number.isInteger(budget?.[key]) && budget[key] > 0, `manifest.budgets.${profile}.${key} must be a positive integer`, errors);
    }
    if (budget) assert(budget.sessionBytes >= budget.singleResponseBytes, `manifest.budgets.${profile}.sessionBytes must cover one response`, errors);
  }
  return errors;
}

async function listFiles(root) {
  const rootPath = resolve(root);
  const result = [];
  async function visit(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => compareText(a.name, b.name));
    for (const entry of entries) {
      const absolute = resolve(directory, entry.name);
      const rel = normalizeRelativePath(relative(rootPath, absolute));
      if (entry.isSymbolicLink()) throw new ConstraintCompileError(`Symbolic links are not allowed: ${rel}`);
      if (entry.isDirectory()) await visit(absolute);
      else if (entry.isFile()) result.push({ absolute, relative: rel });
      if (result.length > MAX_SOURCE_FILES) throw new ConstraintCompileError(`Source exceeds ${MAX_SOURCE_FILES} files`);
    }
  }
  await visit(rootPath);
  return result;
}

async function readSource(root) {
  const files = await listFiles(root);
  const sourceFiles = [];
  const sourcePaths = new Map();
  const rules = [];
  const lessons = [];
  const errors = [];
  for (const file of files) {
    const info = await stat(file.absolute);
    if (info.size > MAX_SOURCE_FILE_BYTES) throw new ConstraintCompileError(`${file.relative} exceeds ${MAX_SOURCE_FILE_BYTES} bytes`);
    const raw = normalizeText(await readFile(file.absolute, 'utf8'));
    sourceFiles.push({ path: file.relative, byteLength: Buffer.byteLength(raw), sha256: sha256(raw) });
    sourcePaths.set(file.relative, file.absolute);
    if (!file.relative.toLowerCase().endsWith('.json')) continue;
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch (error) { errors.push(`${file.relative}: invalid JSON: ${error.message}`); continue; }
    const values = Array.isArray(parsed) ? parsed : [parsed];
    if (file.relative.startsWith('rules/')) {
      for (const value of values) { errors.push(...validateRule(value, file.relative)); rules.push({ ...value, __file: file.relative }); }
    } else if (file.relative.startsWith('lessons/')) {
      for (const value of values) { errors.push(...validateLesson(value, file.relative)); lessons.push({ ...value, __file: file.relative }); }
    }
  }
  if (!rules.length) errors.push('source must contain at least one JSON rule under rules/');
  if (errors.length) throw new ConstraintCompileError('Knowledge source validation failed', errors);
  return { sourceFiles, sourcePaths, rules, lessons };
}

async function validateRelationships(rules, lessons, sourceFiles, sourcePaths) {
  const errors = [];
  const ids = new Map();
  const sourcePathSet = new Set(sourceFiles.map(file => file.path));
  const sourceFilesByPath = new Map(sourceFiles.map(file => [file.path, file]));
  const referencedContents = new Map();
  for (const rule of rules) {
    if (ids.has(rule.id)) errors.push(`duplicate rule id ${rule.id}: ${ids.get(rule.id)} and ${rule.__file}`);
    else ids.set(rule.id, rule.__file);
  }
  for (const rule of rules) {
    for (const key of ['requires', 'supersedes', 'conflictsWith']) {
      for (const id of rule[key]) if (!ids.has(id)) errors.push(`${rule.id}: ${key} references missing rule ${id}`);
    }
    for (const reference of rule.sourceReferences) {
      if (!reference.startsWith('https://') && !sourcePathSet.has(normalizeRelativePath(reference))) {
        errors.push(`${rule.id}: sourceReferences points to missing file ${reference}`);
      }
    }
    const localReferences = new Set(rule.sourceReferences.filter(reference => !reference.startsWith('https://')).map(normalizeRelativePath));
    const coveredReferences = new Set();
    for (const location of rule.sourceLocations) {
      const path = normalizeRelativePath(location.path);
      coveredReferences.add(path);
      if (!localReferences.has(path)) errors.push(`${rule.id}: source location ${path} is not declared in sourceReferences`);
      const file = sourceFilesByPath.get(path);
      const absolute = sourcePaths.get(path);
      if (!file || !absolute) {
        errors.push(`${rule.id}: source location points to missing file ${path}`);
        continue;
      }
      let content = referencedContents.get(path);
      if (content === undefined) {
        content = normalizeText(await readFile(absolute, 'utf8'));
        referencedContents.set(path, content);
      }
      if (file.sha256 !== location.sourceSha256) errors.push(`${rule.id}: source file digest mismatch for ${path}`);
      const section = extractAnchoredSection(content, location);
      if (section.error) {
        errors.push(`${rule.id}: ${path}: ${section.error}`);
        continue;
      }
      if (section.heading !== location.heading) errors.push(`${rule.id}: source heading mismatch for ${path}#${location.anchor}`);
      if (sha256(section.quote) !== location.quoteSha256) errors.push(`${rule.id}: source quote digest mismatch for ${path}#${location.anchor}`);
    }
    for (const reference of localReferences) {
      if (!coveredReferences.has(reference)) errors.push(`${rule.id}: local source reference lacks a verified sourceLocation: ${reference}`);
    }
    for (const id of rule.requires) {
      if (rule.conflictsWith.includes(id)) errors.push(`${rule.id}: cannot both require and conflict with ${id}`);
    }
  }
  const lessonIds = new Set();
  for (const lesson of lessons) {
    if (lessonIds.has(lesson.id)) errors.push(`duplicate lesson id ${lesson.id}`);
    lessonIds.add(lesson.id);
    for (const id of lesson.sourceRuleIds) if (!ids.has(id)) errors.push(`${lesson.id}: sourceRuleIds references missing rule ${id}`);
  }
  const visiting = new Set(), visited = new Set();
  const byId = new Map(rules.map(rule => [rule.id, rule]));
  function visit(id, path = []) {
    if (visiting.has(id)) { errors.push(`requires cycle: ${[...path, id].join(' -> ')}`); return; }
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of byId.get(id)?.requires || []) visit(dependency, [...path, id]);
    visiting.delete(id); visited.add(id);
  }
  for (const id of byId.keys()) visit(id);
  if (errors.length) throw new ConstraintCompileError('Knowledge relationship validation failed', errors);
}

function publicRule(rule) {
  const { __file, ...value } = rule;
  return value;
}

function createRuleCard(rule) {
  const clauseMap = new Map(rule.clauses.map(clause => [clause.id, clause]));
  const sourceClauses = rule.compact.sourceClauseIds.map(id => clauseMap.get(id));
  return {
    ruleId: rule.id,
    title: rule.title,
    severity: rule.severity,
    activationScope: rule.activationScope,
    priority: rule.priority,
    disciplines: rule.disciplines,
    platformScope: rule.platformScope,
    sourceClauseIds: rule.compact.sourceClauseIds,
    requirement: rule.compact.requirement,
    preservedConditions: rule.compact.preservedConditions,
    preservedExceptions: rule.compact.preservedExceptions,
    verificationSummary: rule.compact.verificationSummary,
    sourceSha256: sha256(canonicalJson(sourceClauses)),
    provenanceSha256: sha256(canonicalJson(rule.sourceLocations)),
    trust: rule.trust,
    reviewed: rule.compact.reviewed,
  };
}

function createL0Response(manifest, cards) {
  const mandatory = cards.filter(card => card.severity === 'blocking' && card.activationScope === 'global');
  return {
    schemaVersion: 1,
    package: { packageId: manifest.packageId, packageVersion: manifest.packageVersion, packageSha256: '0'.repeat(64) },
    constraintWorkflowStatus: 'plan-required',
    constraintComplianceAchieved: false,
    coverageStatus: 'complete',
    mandatoryRules: mandatory,
    omittedRuleIds: [],
    nextCursor: null,
    statistics: { ruleCount: mandatory.length, cacheHits: 0, truncated: false },
  };
}

function validateBudgets(manifest, cards) {
  const errors = [];
  const l0 = canonicalJson(createL0Response(manifest, cards));
  const byteLength = Buffer.byteLength(l0);
  const economy = manifest.budgets.economy;
  const mandatoryCount = cards.filter(card => card.severity === 'blocking' && card.activationScope === 'global').length;
  if (byteLength > economy.singleResponseBytes) errors.push(`L0 response is ${byteLength} bytes, economy limit is ${economy.singleResponseBytes}`);
  if (mandatoryCount > economy.maxRulesPerResponse) errors.push(`L0 response has ${mandatoryCount} rules, economy limit is ${economy.maxRulesPerResponse}`);
  if (errors.length) throw new ConstraintCompileError('Knowledge response budget validation failed', errors);
  return { l0ResponseBytes: byteLength, mandatoryRuleCount: mandatoryCount };
}

async function ensureWritableOutput(outputDir) {
  const output = resolve(outputDir);
  await mkdir(output, { recursive: true });
  const entries = await readdir(output);
  if (entries.length) throw new ConstraintCompileError(`Output directory must be empty: ${output}`);
  return output;
}

export async function compileKnowledgePackage({ sourceDir, manifestPath, outputDir = null }) {
  const source = resolve(sourceDir);
  const manifest = JSON.parse(normalizeText(await readFile(resolve(manifestPath), 'utf8')));
  const manifestErrors = validateManifest(manifest);
  if (manifestErrors.length) throw new ConstraintCompileError('Package manifest validation failed', manifestErrors);
  const { sourceFiles, sourcePaths, rules, lessons } = await readSource(source);
  await validateRelationships(rules, lessons, sourceFiles, sourcePaths);
  const cards = rules.map(createRuleCard).sort((a, b) => compareText(a.ruleId, b.ruleId));
  const budget = validateBudgets(manifest, cards);
  const relationships = rules.map(rule => ({ id: rule.id, requires: rule.requires, supersedes: rule.supersedes, conflictsWith: rule.conflictsWith })).sort((a, b) => compareText(a.id, b.id));
  const publicRules = rules.map(publicRule).sort((a, b) => compareText(a.id, b.id));
  const publicLessons = lessons.map(({ __file, ...lesson }) => lesson).sort((a, b) => compareText(a.id, b.id));

  const generatedValues = {
    'rule-cards.json': { schemaVersion: 1, rules: cards },
    'relationships.json': { schemaVersion: 1, rules: relationships },
    'knowledge-index.json': { schemaVersion: 1, rules: publicRules, lessons: publicLessons },
    'routing-profile.json': routingProfile,
  };
  const generatedFiles = Object.entries(generatedValues).map(([path, value]) => {
    const content = canonicalJson(value, true);
    return { path: `generated/${path}`, byteLength: Buffer.byteLength(content), sha256: sha256(content), content };
  });
  const files = [...sourceFiles.map(file => ({ ...file, path: `source/${file.path}` })), ...generatedFiles.map(({ content, ...file }) => file)]
    .sort((a, b) => compareText(a.path, b.path));
  const sourceManifestFiles = sourceFiles.map(file => ({ ...file, path: `source/${file.path}` })).sort((a, b) => compareText(a.path, b.path));
  const runtimeFiles = generatedFiles.map(({ content, ...file }) => file).sort((a, b) => compareText(a.path, b.path));
  const sourcePackageSha256 = sha256(canonicalJson({
    packageId: manifest.packageId,
    packageVersion: manifest.packageVersion,
    compilerVersion: manifest.compilerVersion,
    files: sourceManifestFiles,
  }));
  const runtimeBundleSha256 = computeRuntimeBundleSha256(manifest, runtimeFiles);
  const packageSha256 = sha256(canonicalJson({
    packageId: manifest.packageId,
    packageVersion: manifest.packageVersion,
    manifestSchemaVersion: manifest.manifestSchemaVersion,
    ruleSchemaVersion: manifest.ruleSchemaVersion,
    lessonSchemaVersion: manifest.lessonSchemaVersion,
    taskContextSchemaVersion: manifest.taskContextSchemaVersion,
    taskPlanSchemaVersion: manifest.taskPlanSchemaVersion,
    compilerVersion: manifest.compilerVersion,
    files,
  }));
  const packageManifest = {
    ...manifest,
    packageSha256,
    sourcePackageSha256,
    runtimeBundleSha256,
    signatureAlgorithm: manifest.trustStatus === 'signed' ? 'Ed25519' : null,
    signature: null,
    signingKeyId: null,
    files,
    sourceFiles: sourceManifestFiles,
    runtimeFiles,
  };
  const report = {
    schemaVersion: 1,
    packageId: manifest.packageId,
    packageVersion: manifest.packageVersion,
    packageSha256,
    sourcePackageSha256,
    runtimeBundleSha256,
    sourceFileCount: sourceFiles.length,
    ruleCount: rules.length,
    lessonCount: lessons.length,
    l0ResponseBytes: budget.l0ResponseBytes,
    mandatoryRuleCount: budget.mandatoryRuleCount,
    deterministicInputs: true,
  };

  if (outputDir) {
    const output = await ensureWritableOutput(outputDir);
    for (const file of generatedFiles) await writeFile(resolve(output, file.path.replace(/^generated\//, '')), file.content, 'utf8');
    await writeFile(resolve(output, 'package-manifest.json'), canonicalJson(packageManifest, true), 'utf8');
    await writeFile(resolve(output, 'build-report.json'), canonicalJson(report, true), 'utf8');
  }
  return { manifest: packageManifest, report, generated: generatedValues };
}

export async function inventoryDirectory(rootDir, { exclude = [] } = {}) {
  const root = resolve(rootDir);
  const excluded = new Set(exclude.map(normalizeRelativePath));
  const listed = await listFiles(root);
  const files = [];
  for (const file of listed) {
    if (excluded.has(file.relative)) continue;
    const raw = await readFile(file.absolute);
    const hashInput = /\.(?:json|md|ps1|py)$/i.test(file.relative)
      ? Buffer.from(normalizeText(raw.toString('utf8')), 'utf8')
      : raw;
    files.push({ path: file.relative, byteLength: hashInput.length, sha256: sha256(hashInput) });
  }
  files.sort((a, b) => compareText(a.path, b.path));
  return {
    schemaVersion: 1,
    fileCount: files.length,
    markdownCount: files.filter(file => file.path.toLowerCase().endsWith('.md')).length,
    aggregateSha256: sha256(canonicalJson(files)),
    files,
  };
}

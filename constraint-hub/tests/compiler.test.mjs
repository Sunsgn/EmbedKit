import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compileKnowledgePackage,
  computeRuntimeBundleSha256,
  ConstraintCompileError,
  inventoryDirectory,
  sha256,
} from '../compiler/index.mjs';
import { ConstraintPackageLoadError, createPackageRuntimeManager, loadConstraintRuntimeBundle } from '../runtime/package-loader.mjs';
import { routingProfile, signalMatches } from '../routing/profile.mjs';
import { bundledSchema, schema, validate } from '../validation/schema-validator.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixtureSource = resolve(here, 'fixtures/source');
const rootManifest = resolve(here, '../manifest.json');

async function temporaryPackage() {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-constraint-hub-'));
  const source = join(root, 'source');
  await cp(fixtureSource, source, { recursive: true });
  const manifest = join(root, 'manifest.json');
  await cp(rootManifest, manifest);
  return { root, source, manifest };
}

async function rewriteRuntimeJson(output, name, mutate) {
  const target = join(output, name);
  const value = JSON.parse(await readFile(target, 'utf8'));
  mutate(value);
  const content = `${JSON.stringify(value, null, 2)}\n`;
  await writeFile(target, content, 'utf8');
  const manifestPath = join(output, 'package-manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const entry = manifest.runtimeFiles.find(file => file.path === `generated/${name}`);
  entry.byteLength = Buffer.byteLength(content);
  entry.sha256 = sha256(content);
  manifest.runtimeBundleSha256 = computeRuntimeBundleSha256(manifest, manifest.runtimeFiles);
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

test('compiles deterministic indexes and package hashes', async () => {
  const first = await temporaryPackage();
  const second = await temporaryPackage();
  const outputA = join(first.root, 'generated-a');
  const outputB = join(second.root, 'generated-b');
  const resultA = await compileKnowledgePackage({ sourceDir: first.source, manifestPath: first.manifest, outputDir: outputA });
  const resultB = await compileKnowledgePackage({ sourceDir: second.source, manifestPath: second.manifest, outputDir: outputB });

  assert.equal(resultA.report.ruleCount, 6);
  assert.equal(resultA.report.lessonCount, 1);
  assert.equal(resultA.report.mandatoryRuleCount, 1);
  assert.equal(resultA.report.packageSha256, resultB.report.packageSha256);
  assert.deepEqual(await readdir(outputA), await readdir(outputB));
  for (const name of await readdir(outputA)) {
    assert.equal(await readFile(join(outputA, name), 'utf8'), await readFile(join(outputB, name), 'utf8'));
  }
});

test('refuses to write into a non-empty output directory', async () => {
  const value = await temporaryPackage();
  const output = join(value.root, 'output');
  await mkdir(output);
  await writeFile(join(output, 'owned.txt'), 'user data', 'utf8');
  await assert.rejects(
    compileKnowledgePackage({ sourceDir: value.source, manifestPath: value.manifest, outputDir: output }),
    error => error instanceof ConstraintCompileError && /must be empty/.test(error.message),
  );
  assert.equal(await readFile(join(output, 'owned.txt'), 'utf8'), 'user data');
});

test('rejects an AI-proposed published blocking rule', async () => {
  const value = await temporaryPackage();
  const path = join(value.source, 'rules', 'TEST-CORE-001.json');
  const rule = await readJson(path);
  rule.trust = 'ai-proposed';
  await writeFile(path, JSON.stringify(rule, null, 2), 'utf8');
  await assert.rejects(
    compileKnowledgePackage({ sourceDir: value.source, manifestPath: value.manifest }),
    error => error instanceof ConstraintCompileError && error.details.some(item => item.includes('published rule requires')),
  );
});

test('rejects non-blocking global rules and budgets only global blockers at L0', async () => {
  const temporary = await temporaryPackage();
  const rulePath = join(temporary.source, 'rules/TEST-SW-001.json');
  const rule = JSON.parse(await readFile(rulePath, 'utf8'));
  rule.activationScope = 'global';
  await writeFile(rulePath, JSON.stringify(rule), 'utf8');
  await assert.rejects(
    () => compileKnowledgePackage({ sourceDir: temporary.source, manifestPath: temporary.manifest }),
    error => error instanceof ConstraintCompileError && error.details.some(detail => detail.includes('global rules must be blocking')),
  );
  const compiled = await compileKnowledgePackage({ sourceDir: fixtureSource, manifestPath: rootManifest });
  assert.equal(compiled.report.mandatoryRuleCount, 1);
  assert.equal(compiled.generated['rule-cards.json'].rules.filter(rule => rule.severity === 'blocking').length, 2);
});

test('rejects missing rule dependencies', async () => {
  const value = await temporaryPackage();
  const path = join(value.source, 'rules', 'TEST-SW-001.json');
  const rule = await readJson(path);
  rule.requires = ['MISSING-RULE-001'];
  await writeFile(path, JSON.stringify(rule, null, 2), 'utf8');
  await assert.rejects(
    compileKnowledgePackage({ sourceDir: value.source, manifestPath: value.manifest }),
    error => error instanceof ConstraintCompileError && error.details.some(item => item.includes('missing rule')),
  );
});

test('rejects missing local source references', async () => {
  const value = await temporaryPackage();
  const path = join(value.source, 'rules', 'TEST-CORE-001.json');
  const rule = await readJson(path);
  rule.sourceReferences = ['rules/not-present.md'];
  await writeFile(path, JSON.stringify(rule, null, 2), 'utf8');
  await assert.rejects(
    compileKnowledgePackage({ sourceDir: value.source, manifestPath: value.manifest }),
    error => error instanceof ConstraintCompileError && error.details.some(item => item.includes('missing file')),
  );
});

test('rejects stale source location digests and anchors', async () => {
  const value = await temporaryPackage();
  const path = join(value.source, 'rules', 'TEST-CORE-001.json');
  const rule = await readJson(path);
  rule.sourceLocations[0].quoteSha256 = '00'.repeat(32);
  await writeFile(path, JSON.stringify(rule, null, 2), 'utf8');
  await assert.rejects(
    compileKnowledgePackage({ sourceDir: value.source, manifestPath: value.manifest }),
    error => error instanceof ConstraintCompileError && error.details.some(item => item.includes('source quote digest mismatch')),
  );
});

test('rejects duplicate rule ids', async () => {
  const value = await temporaryPackage();
  await cp(join(value.source, 'rules', 'TEST-CORE-001.json'), join(value.source, 'rules', 'duplicate.json'));
  await assert.rejects(
    compileKnowledgePackage({ sourceDir: value.source, manifestPath: value.manifest }),
    error => error instanceof ConstraintCompileError && error.details.some(item => item.includes('duplicate rule id')),
  );
});

test('fails closed when the complete L0 response exceeds the economy budget', async () => {
  const value = await temporaryPackage();
  const manifest = await readJson(value.manifest);
  manifest.budgets.economy.singleResponseBytes = 64;
  manifest.budgets.economy.sessionBytes = 64;
  await writeFile(value.manifest, JSON.stringify(manifest, null, 2), 'utf8');
  await assert.rejects(
    compileKnowledgePackage({ sourceDir: value.source, manifestPath: value.manifest }),
    error => error instanceof ConstraintCompileError && error.details.some(item => item.includes('economy limit')),
  );
});

test('creates a stable read-only directory inventory', async () => {
  const first = await inventoryDirectory(fixtureSource);
  const second = await inventoryDirectory(fixtureSource);
  assert.equal(first.fileCount, 8);
  assert.equal(first.markdownCount, 1);
  assert.equal(first.aggregateSha256, second.aggregateSha256);
  assert.equal(first.files.length, 8);
  assert.ok(first.files.every(file => /^[a-f0-9]{64}$/.test(file.sha256)));
});

test('normalizes text line endings in directory inventory hashes', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'embedkit-inventory-eol-'));
  const lfRoot = join(temporary, 'lf');
  const crlfRoot = join(temporary, 'crlf');
  try {
    await Promise.all([mkdir(lfRoot), mkdir(crlfRoot)]);
    await Promise.all([
      writeFile(join(lfRoot, 'rule.md'), '# Rule\n\nText\n', 'utf8'),
      writeFile(join(crlfRoot, 'rule.md'), '# Rule\r\n\r\nText\r\n', 'utf8'),
    ]);
    const [lf, crlf] = await Promise.all([inventoryDirectory(lfRoot), inventoryDirectory(crlfRoot)]);
    assert.deepEqual(crlf, lf);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test('all published JSON schemas parse and declare draft 2020-12', async () => {
  const schemaDir = resolve(here, '../schemas');
  const names = (await readdir(schemaDir)).filter(name => name.endsWith('.json'));
  assert.ok(names.length >= 7);
  for (const name of names) {
    const schema = await readJson(join(schemaDir, name));
    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.equal(schema.type, 'object');
  }
});

test('executes task request schemas and publishes a self-contained MCP input contract', () => {
  const valid = validate('task-request.schema.json', {
    task: 'Review PCB evidence',
    requestedDisciplines: ['pcb'],
    artifacts: [{ id: 'pcb-1', type: 'pcb', format: 'generic', sha256: 'ab'.repeat(32), byteLength: 1, capturedAt: '2026-11-27T00:00:00.000Z', source: 'eda-export', parseStatus: 'parsed' }],
  });
  assert.equal(valid.valid, true);
  const invalid = validate('task-request.schema.json', { task: 'x', unexpected: true });
  assert.equal(invalid.valid, false);
  const published = JSON.stringify(bundledSchema('task-request.schema.json'));
  assert.equal(published.includes('"$ref":"https://embedkit.local/schemas/artifact-evidence.schema.json'), false);
  assert.equal(published.includes('"$ref":"https://embedkit.local/schemas/hardware-hazard-assessment.schema.json'), false);
});

test('keeps routing profiles complete and uses bounded English matching', () => {
  const artifactTypes = schema('artifact-evidence.schema.json').properties.type.enum;
  assert.deepEqual(Object.keys(routingProfile.artifactDisciplines).sort(), [...artifactTypes].sort());
  assert.equal(signalMatches('current software', { value: 'current', match: 'word' }), true);
  assert.equal(signalMatches('currently running', { value: 'current', match: 'word' }), false);
  assert.equal(signalMatches('修改GPIO驱动', { value: 'gpio', match: 'word' }), true);
});

test('loads a verified runtime bundle and rejects file tampering', async () => {
  const temporary = await temporaryPackage();
  const output = join(temporary.root, 'runtime');
  const compiled = await compileKnowledgePackage({ sourceDir: temporary.source, manifestPath: temporary.manifest, outputDir: output });
  const loaded = await loadConstraintRuntimeBundle(output);
  assert.equal(loaded.verified, true);
  assert.equal(loaded.manifest.sourcePackageSha256, compiled.manifest.sourcePackageSha256);
  assert.equal(loaded.manifest.runtimeBundleSha256, compiled.manifest.runtimeBundleSha256);
  await writeFile(join(output, 'knowledge-index.json'), `${await readFile(join(output, 'knowledge-index.json'), 'utf8')} `, 'utf8');
  await assert.rejects(() => loadConstraintRuntimeBundle(output), error => error instanceof ConstraintPackageLoadError && error.code === 'invalid-package');
});

test('rejects internally inconsistent indexes even when bundle hashes are recomputed', async () => {
  const temporary = await temporaryPackage();
  const output = join(temporary.root, 'runtime');
  await compileKnowledgePackage({ sourceDir: temporary.source, manifestPath: temporary.manifest, outputDir: output });
  const cardsPath = join(output, 'rule-cards.json');
  const cards = JSON.parse(await readFile(cardsPath, 'utf8'));
  cards.rules.pop();
  const content = `${JSON.stringify(cards, null, 2)}\n`;
  await writeFile(cardsPath, content, 'utf8');
  const manifestPath = join(output, 'package-manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const entry = manifest.runtimeFiles.find(file => file.path === 'generated/rule-cards.json');
  entry.byteLength = Buffer.byteLength(content);
  entry.sha256 = sha256(content);
  manifest.runtimeBundleSha256 = computeRuntimeBundleSha256(manifest, manifest.runtimeFiles);
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await assert.rejects(() => loadConstraintRuntimeBundle(output), error => error instanceof ConstraintPackageLoadError && /Rule cards/.test(error.message));
});

test('rejects altered compact cards even when bundle hashes are recomputed', async () => {
  const temporary = await temporaryPackage();
  const output = join(temporary.root, 'runtime');
  await compileKnowledgePackage({ sourceDir: temporary.source, manifestPath: temporary.manifest, outputDir: output });
  await rewriteRuntimeJson(output, 'rule-cards.json', cards => { cards.rules[0].requirement = 'tampered'; });
  await assert.rejects(
    () => loadConstraintRuntimeBundle(output),
    error => error instanceof ConstraintPackageLoadError && /compact field mismatch/.test(error.message),
  );
});

test('rejects incompatible manifests and semantic routing cycles', async () => {
  const incompatible = await temporaryPackage();
  const incompatibleOutput = join(incompatible.root, 'runtime');
  await compileKnowledgePackage({ sourceDir: incompatible.source, manifestPath: incompatible.manifest, outputDir: incompatibleOutput });
  const manifestPath = join(incompatibleOutput, 'package-manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.compilerVersion = '9.0.0';
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await assert.rejects(() => loadConstraintRuntimeBundle(incompatibleOutput), error => error instanceof ConstraintPackageLoadError && /incompatible/.test(error.message));

  const cyclic = await temporaryPackage();
  const cyclicOutput = join(cyclic.root, 'runtime');
  await compileKnowledgePackage({ sourceDir: cyclic.source, manifestPath: cyclic.manifest, outputDir: cyclicOutput });
  await rewriteRuntimeJson(cyclicOutput, 'routing-profile.json', profile => { profile.closure.hardware = ['pcb']; });
  await assert.rejects(() => loadConstraintRuntimeBundle(cyclicOutput), error => error instanceof ConstraintPackageLoadError && /semantics/.test(error.message));
});

test('activates verified bundles atomically, pins existing services, and rolls back', async () => {
  async function build(version) {
    const temporary = await temporaryPackage();
    const manifest = JSON.parse(await readFile(temporary.manifest, 'utf8'));
    manifest.packageVersion = version;
    await writeFile(temporary.manifest, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    const output = join(temporary.root, 'runtime');
    await compileKnowledgePackage({ sourceDir: temporary.source, manifestPath: temporary.manifest, outputDir: output });
    return output;
  }
  const firstOutput = await build('0.2.0-alpha.1');
  const secondOutput = await build('0.2.0-alpha.2');
  const manager = createPackageRuntimeManager();
  assert.throws(() => manager.createService(), error => error instanceof ConstraintPackageLoadError);
  assert.throws(() => manager.activate({}), error => error instanceof ConstraintPackageLoadError);
  await manager.activateDirectory(firstOutput);
  const pinned = manager.createService();
  assert.equal(pinned.packageStatus().packageVersion, '0.2.0-alpha.1');
  await manager.activateDirectory(secondOutput);
  assert.equal(manager.createService().packageStatus().packageVersion, '0.2.0-alpha.2');
  assert.equal(pinned.packageStatus().packageVersion, '0.2.0-alpha.1');
  await assert.rejects(() => manager.activateDirectory(join(secondOutput, 'missing')), error => error instanceof ConstraintPackageLoadError);
  assert.equal(manager.status().packageVersion, '0.2.0-alpha.2');
  manager.rollback();
  assert.equal(manager.createService().packageStatus().packageVersion, '0.2.0-alpha.1');
});

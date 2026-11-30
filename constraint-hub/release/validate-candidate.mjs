#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { canonicalJson, inventoryDirectory, sha256 } from '../compiler/index.mjs';
import { loadConstraintRuntimeBundle } from '../runtime/package-loader.mjs';
import { validate } from '../validation/schema-validator.mjs';

const MAX_OUTPUT_BYTES = 1024 * 1024;
const COMMAND_TIMEOUT_MS = 60_000;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function inside(root, path) {
  const target = resolve(root, path);
  const fromRoot = relative(resolve(root), target);
  assert(fromRoot && !fromRoot.startsWith('..') && !isAbsolute(fromRoot), `Path escapes root: ${path}`);
  return target;
}

async function run(command, args, options) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks = [];
    let bytes = 0;
    let overflow = false;
    const collect = chunk => {
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT_BYTES) { overflow = true; child.kill(); return; }
      chunks.push(chunk);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const timer = setTimeout(() => child.kill(), COMMAND_TIMEOUT_MS);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => {
      clearTimeout(timer);
      const output = Buffer.concat(chunks).toString('utf8').replaceAll('\r\n', '\n');
      if (overflow) return reject(new Error(`${options.label} exceeded the ${MAX_OUTPUT_BYTES}-byte output limit`));
      if (code !== 0) return reject(new Error(`${options.label} failed with exit code ${code}: ${output.slice(-2000)}`));
      resolvePromise(output);
    });
  });
}

async function assertNoPythonCache(root) {
  const pending = [resolve(root)];
  while (pending.length) {
    const directory = pending.pop();
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name);
      assert(entry.name !== '__pycache__' && !entry.name.endsWith('.pyc'), `Python cache is forbidden in the authoritative package: ${path}`);
      if (entry.isDirectory()) pending.push(path);
    }
  }
}

function checkEvidence(command, summary, output) {
  return { status: 'passed', command, summary, outputSha256: sha256(output) };
}

export async function validateReleaseCandidate({ authorityRoot, candidateRoot, outputPath, now = () => new Date().toISOString() } = {}) {
  assert(typeof authorityRoot === 'string' && authorityRoot.trim(), 'An authoritative constraint root is required');
  assert(typeof candidateRoot === 'string' && candidateRoot.trim(), 'A candidate root is required');
  const authority = resolve(authorityRoot);
  const candidate = resolve(candidateRoot);
  const candidateFromAuthority = relative(authority, candidate);
  assert(candidateFromAuthority && (candidateFromAuthority === '..' || candidateFromAuthority.startsWith(`..${sep}`) || isAbsolute(candidateFromAuthority)), 'Candidate root must be outside the authoritative package');
  const evidencePath = outputPath ? resolve(outputPath) : inside(candidate, 'candidate-validation-evidence.json');
  const fromCandidate = relative(candidate, evidencePath);
  assert(fromCandidate && !fromCandidate.startsWith('..') && !isAbsolute(fromCandidate), 'Validation evidence must be written inside the candidate root');

  const [inventory, migrationReport, runtime] = await Promise.all([
    inventoryDirectory(authority),
    readFile(inside(candidate, 'migration-report.json'), 'utf8').then(JSON.parse),
    loadConstraintRuntimeBundle(inside(candidate, 'runtime')),
  ]);
  assert(inventory.aggregateSha256 === migrationReport.baseline.aggregateSha256, 'Candidate is not bound to the current authoritative package');
  assert(migrationReport.candidate.ruleCount === 25, `Full candidate must contain 25 rules, got ${migrationReport.candidate.ruleCount}`);
  assert(runtime.knowledgeIndex.rules.length === 25 && runtime.knowledgeIndex.rules.every(rule => rule.status === 'candidate'), 'Release validation requires a candidate-only 25-rule runtime');
  assert(runtime.manifest.sourcePackageSha256 === migrationReport.candidate.sourcePackageSha256, 'Candidate report and source package hashes differ');
  assert(runtime.manifest.runtimeBundleSha256 === migrationReport.candidate.runtimeBundleSha256, 'Candidate report and runtime bundle hashes differ');
  await assertNoPythonCache(authority);

  const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const powerShell = process.platform === 'win32' ? 'powershell' : 'pwsh';
  const softwareOutput = await run(python, ['-B', inside(authority, 'tools/check_constraints.py'), '--root', authority], { cwd: authority, label: 'Software constraint check' });
  const software = softwareOutput.match(/errors=(\d+), warnings=(\d+)/);
  assert(software && Number(software[1]) === 0 && Number(software[2]) === 0, 'Software constraint check did not report errors=0, warnings=0');

  const unitOutput = await run(python, ['-B', '-m', 'unittest', 'discover', '-s', inside(authority, 'tools/tests'), '-p', 'test_*.py'], { cwd: authority, label: 'Constraint checker unit tests' });
  const unitTests = unitOutput.match(/Ran (\d+) tests?/);
  assert(unitTests && /\nOK\s*$/.test(unitOutput) && Number(unitTests[1]) >= 27, 'Constraint checker unit tests did not pass the 27-test baseline');

  const hardwareOutput = await run(powerShell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', inside(authority, 'tools/validate_hardware_constraints.ps1'), '-ConstraintRoot', authority], { cwd: authority, label: 'Hardware constraint regression' });
  const hardware = hardwareOutput.match(/SUMMARY markdown=(\d+) pass=(\d+) fail=(\d+)/);
  assert(hardware && Number(hardware[1]) === 86 && Number(hardware[2]) === 68 && Number(hardware[3]) === 0, 'Hardware regression did not report markdown=86 pass=68 fail=0');
  await assertNoPythonCache(authority);

  const [pythonVersion, powerShellVersion] = await Promise.all([
    run(python, ['--version'], { cwd: authority, label: 'Python version probe' }),
    run(powerShell, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { cwd: authority, label: 'PowerShell version probe' }),
  ]);
  const evidence = {
    schemaVersion: 1,
    generatedAt: now(),
    authority: { fileCount: inventory.fileCount, markdownCount: inventory.markdownCount, aggregateSha256: inventory.aggregateSha256 },
    candidate: {
      packageId: runtime.manifest.packageId,
      packageVersion: runtime.manifest.packageVersion,
      ruleCount: runtime.knowledgeIndex.rules.length,
      sourcePackageSha256: runtime.manifest.sourcePackageSha256,
      runtimeBundleSha256: runtime.manifest.runtimeBundleSha256,
    },
    environment: { platform: `${process.platform}-${process.arch}`, nodeVersion: process.version, pythonVersion: pythonVersion.trim(), powerShellVersion: powerShellVersion.trim() },
    checks: {
      software: checkEvidence('python -B tools/check_constraints.py --root .', { errors: 0, warnings: 0 }, softwareOutput),
      unitTests: checkEvidence("python -B -m unittest discover -s tools/tests -p 'test_*.py'", { passed: Number(unitTests[1]), failed: 0 }, unitOutput),
      hardware: checkEvidence('powershell -NoProfile -ExecutionPolicy Bypass -File tools/validate_hardware_constraints.ps1 -ConstraintRoot .', { markdown: 86, pass: 68, fail: 0 }, hardwareOutput),
    },
    decision: {
      status: 'candidate-validated',
      formalRelease: false,
      releaseBlockers: ['Signed release proof is absent', 'Explicit release approval is absent', 'Rollback package has not been registered'],
    },
  };
  const contract = validate('candidate-validation-evidence.schema.json', evidence);
  assert(contract.valid, `Candidate validation evidence violates its schema: ${JSON.stringify(contract.errors)}`);
  await writeFile(evidencePath, canonicalJson(evidence, true), { encoding: 'utf8', flag: 'wx' });
  return Object.freeze({ evidence, evidencePath });
}

function parseArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    assert(['--authority-root', '--candidate-root', '--output'].includes(key) && args[index + 1], `Unknown or incomplete argument: ${key}`);
    options[key.slice(2)] = args[++index];
  }
  assert(options['authority-root'] && options['candidate-root'], 'Usage: validate-candidate.mjs --authority-root <authority> --candidate-root <candidate> [--output <candidate/evidence.json>]');
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const result = await validateReleaseCandidate({ authorityRoot: args['authority-root'], candidateRoot: args['candidate-root'], outputPath: args.output });
    process.stdout.write(`${JSON.stringify({ evidencePath: result.evidencePath, decision: result.evidence.decision, checks: result.evidence.checks }, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

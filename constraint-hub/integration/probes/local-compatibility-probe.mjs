#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
export const repositoryRoot = resolve(moduleDirectory, '../../..');
const OUTPUT_PATH = 'constraint-hub/integration/evidence/phase-0-local-compatibility-summary.json';
const MAX_OUTPUT_BYTES = 64 * 1024;
const CLIENTS = [
  { id: 'codex', executable: 'codex', versionArgs: ['--version'], windowsTargets: [{ path: 'node_modules/@openai/codex/bin/codex.js', runtime: 'node' }], configPath: '.codex/config.toml', expected: ['[mcp_servers.embedkit_constraints]', 'constraint-hub/mcp/project-server.mjs'] },
  { id: 'claude-code', executable: 'claude', versionArgs: ['--version'], windowsTargets: [{ path: 'node_modules/@anthropic-ai/claude-code/bin/claude.exe', runtime: 'native' }], configPath: '.mcp.json', expected: ['embedkit_constraints', 'constraint-hub/mcp/project-server.mjs'] },
  { id: 'gemini-cli', executable: 'gemini', versionArgs: ['--version'], windowsTargets: [{ path: 'node_modules/@google/gemini-cli/dist/index.js', runtime: 'node' }], configPath: '.gemini/settings.json', expected: ['embedkit_constraints', 'constraint-hub/mcp/project-server.mjs'] }
];

const digest = value => createHash('sha256').update(value).digest('hex');
const normalizedVersion = output => output.replace(/[\r\n]+/g, ' ').trim().slice(0, 160);

export function resolveClientInvocation(adapter, { platform = process.platform, find = spawnSync } = {}) {
  if (platform !== 'win32') return { executable: adapter.executable, args: adapter.versionArgs };
  let found;
  try { found = find('where.exe', [adapter.executable], { encoding: 'utf8', windowsHide: true, shell: false, timeout: 5000, maxBuffer: MAX_OUTPUT_BYTES }); } catch { return null; }
  if (found.error || found.status !== 0) return null;
  const directories = [...new Set(String(found.stdout ?? '').split(/\r?\n/).map(value => value.trim()).filter(Boolean).map(dirname))];
  for (const directory of directories) for (const target of adapter.windowsTargets ?? []) {
    const entrypoint = resolve(directory, target.path);
    if (!existsSync(entrypoint)) continue;
    return target.runtime === 'node' ? { executable: process.execPath, args: [entrypoint, ...adapter.versionArgs] } : { executable: entrypoint, args: adapter.versionArgs };
  }
  return null;
}

export function inspectClient(adapter, { root = repositoryRoot, run = spawnSync, resolveInvocation = resolveClientInvocation } = {}) {
  const config = resolve(root, adapter.configPath);
  const configText = existsSync(config) ? readFileSync(config, 'utf8') : '';
  let result;
  const invocation = resolveInvocation(adapter);
  try { result = invocation ? run(invocation.executable, invocation.args, { cwd: root, encoding: 'utf8', windowsHide: true, shell: false, timeout: 10_000, maxBuffer: MAX_OUTPUT_BYTES }) : { error: new Error('client unavailable') }; } catch (error) { result = { error }; }
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  const detected = !result.error && result.status === 0 && Boolean(normalizedVersion(output));
  const configMatches = Boolean(configText) && adapter.expected.every(value => configText.includes(value));
  return {
    id: adapter.id,
    detected,
    version: detected ? normalizedVersion(output) : null,
    transport: 'stdio',
    projectConfig: { relativePath: adapter.configPath, present: Boolean(configText), matchesCandidateLauncher: configMatches, sha256: configText ? digest(configText.replaceAll('\r\n', '\n')) : null },
    discoveryStatus: !detected ? 'client-unavailable' : configMatches ? 'configured-not-approved' : 'configuration-mismatch',
    realCallStatus: 'not-run-human-gate'
  };
}

export async function probeCandidateServer({ root = repositoryRoot, spawnProcess = spawn } = {}) {
  const launcher = resolve(root, 'constraint-hub/mcp/project-server.mjs');
  return await new Promise(resolveDone => {
    const child = spawnProcess(process.execPath, [launcher], { cwd: root, env: { PATH: process.env.PATH ?? '', SYSTEMROOT: process.env.SYSTEMROOT ?? '', WINDIR: process.env.WINDIR ?? '', TEMP: process.env.TEMP ?? '', TMP: process.env.TMP ?? '' }, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const iterator = lines[Symbol.asyncIterator](); let finished = false;
    const finish = result => { if (finished) return; finished = true; clearTimeout(timer); lines.close(); if (child.exitCode === null) child.kill(); resolveDone(result); };
    const timer = setTimeout(() => finish({ status: 'failed', errorCode: 'timeout' }), 20_000);
    child.once('error', () => finish({ status: 'failed', errorCode: 'launcher-unavailable' }));
    (async () => {
      try {
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'embedkit-local-probe', version: '1' } } })}\n`);
        const initialize = JSON.parse((await iterator.next()).value);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'constraints_package_status', arguments: {} } })}\n`);
        const status = JSON.parse((await iterator.next()).value), boundary = status.result?._meta?.constraintHubBoundary, structured = status.result?.structuredContent;
        if (initialize.result?.serverInfo?.name !== 'embedkit-constraint-hub' || structured?.ruleCount !== 25 || boundary?.formalRelease !== false || boundary?.readOnly !== true) return finish({ status: 'failed', errorCode: 'unexpected-boundary' });
        finish({ status: 'passed', serverName: initialize.result.serverInfo.name, ruleCount: structured.ruleCount, mode: boundary.mode, readOnly: boundary.readOnly, formalRelease: boundary.formalRelease });
      } catch { finish({ status: 'failed', errorCode: 'invalid-response' }); }
    })();
  });
}

export async function collectLocalCompatibilityEvidence(options = {}) {
  const clients = CLIENTS.map(adapter => inspectClient(adapter, options));
  const runtime = await probeCandidateServer(options);
  return {
    schema: 'embedkit.constraint-integration-local-compatibility-evidence',
    version: 1,
    generatedAt: new Date().toISOString(),
    requirementIds: ['CH-AUTO-01', 'CH-COMP-01', 'CH-RUN-01'],
    environment: { platform: process.platform, architecture: process.arch, nodeVersion: process.version },
    clients,
    runtime,
    releaseDecision: {
      mode: 'candidate-preview-disabled-by-default',
      formalArtifactsAvailable: false,
      formalReleaseClaimed: false,
      reason: 'No externally signed formal bundle, rollback bundle, and trusted public key were provided; HG-04 remains unapproved.'
    },
    officialDocumentation: { status: 'unavailable-http-403', verifiedAt: null, consequence: 'Local CLI evidence cannot establish official support.' },
    unresolvedDecisions: ['D0-01-real-client-call', 'D0-02-browser-pna-matrix', 'D0-03-native-approval-ui', 'D0-04-formal-release-artifacts', 'D0-05-filesystem-and-keystore-matrix', 'D0-06-supported-version-ranges', 'D0-07-trusted-launcher-layout', 'D0-08-update-and-uninstall-lifecycle'],
    privacy: 'Contains client identifiers and versions, relative configuration paths and content digests only. No absolute paths, credentials, configuration contents or user source are included.'
  };
}

export function reuseGeneratedAtWhenUnchanged(previous, current) {
  const comparable = value => JSON.stringify({ ...value, generatedAt: null });
  if (previous && comparable(previous) === comparable(current)) return { ...current, generatedAt: previous.generatedAt };
  return current;
}

function validateOutput(value) {
  if (value !== OUTPUT_PATH || isAbsolute(value)) throw new Error(`output must be ${OUTPUT_PATH}`);
  const target = resolve(repositoryRoot, value);
  if (relative(repositoryRoot, target).startsWith('..')) throw new Error('output escaped repository');
  return target;
}

async function main() {
  const outputIndex = process.argv.indexOf('--output');
  if (outputIndex < 0 || !process.argv[outputIndex + 1]) throw new Error(`usage: local-compatibility-probe.mjs --output ${OUTPUT_PATH}`);
  const target = validateOutput(process.argv[outputIndex + 1]); let evidence = await collectLocalCompatibilityEvidence();
  if (existsSync(target)) {
    try {
      const previous = JSON.parse(readFileSync(target, 'utf8'));
      evidence = reuseGeneratedAtWhenUnchanged(previous, evidence);
    } catch { /* replace damaged generated evidence atomically */ }
  }
  const text = `${JSON.stringify(evidence, null, 2)}\n`;
  if (Buffer.byteLength(text) > 256 * 1024) throw new Error('evidence exceeds 256 KiB');
  mkdirSync(dirname(target), { recursive: true });
  const temporary = `${target}.tmp-${process.pid}`; writeFileSync(temporary, text, { encoding: 'utf8', flag: 'wx' }); renameSync(temporary, target);
  process.stdout.write(`${JSON.stringify({ output: OUTPUT_PATH, clients: evidence.clients.map(item => ({ id: item.id, detected: item.detected, discoveryStatus: item.discoveryStatus })), runtime: evidence.runtime.status, formalRelease: false })}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });

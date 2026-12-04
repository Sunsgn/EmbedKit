#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const inputPath = 'constraint-hub/integration/evidence/phase-0-local-compatibility-summary.json';
const outputPath = 'constraint-hub/integration/evidence/phase-0-degradation-decisions.json';
const sha256 = value => createHash('sha256').update(value).digest('hex');

export function buildDegradationDecisions(evidence) {
  if (evidence?.schema !== 'embedkit.constraint-integration-local-compatibility-evidence' || evidence.version !== 1) throw new Error('unsupported local compatibility evidence');
  if (evidence.runtime?.status !== 'passed' || evidence.runtime?.readOnly !== true || evidence.runtime?.formalRelease !== false) throw new Error('candidate runtime boundary was not verified');
  if (evidence.clients.some(client => client.realCallStatus === 'passed')) throw new Error('real client calls require a separate reviewed capability decision');
  const detected = evidence.clients.filter(client => client.detected && client.projectConfig?.matchesCandidateLauncher).map(client => client.id).sort();
  return {
    schema: 'embedkit.constraint-integration-phase-0-decisions',
    version: 1,
    generatedAt: new Date().toISOString(),
    basedOn: { schema: evidence.schema, sha256: sha256(`${JSON.stringify(evidence, null, 2)}\n`) },
    outcome: 'completed-with-read-only-degradation',
    capabilityDeclaration: {
      releaseSupportedClients: [],
      candidateDetectedClients: detected,
      unsupportedClients: evidence.clients.filter(client => !client.detected).map(client => client.id).sort(),
      formalRuntime: false,
      candidateRuntimeDefaultEnabled: false,
      pagesLoopbackManagement: false,
      nativeWriteApproval: false,
      projectConfigurationWrites: false,
      automaticUpdates: false
    },
    decisions: [
      { id: 'D0-01', outcome: 'degraded', boundary: 'No client is release-supported until a real login, first-trust and MCP call passes.', reopenGateIds: ['HG-02'] },
      { id: 'D0-02', outcome: 'degraded', boundary: 'Pages-to-loopback management is disabled until the browser/PNA matrix passes.', reopenGateIds: ['HG-06'] },
      { id: 'D0-03', outcome: 'degraded', boundary: 'Project writes are disabled because no native approval UI has passed.', reopenGateIds: ['HG-03', 'HG-06'] },
      { id: 'D0-04', outcome: 'degraded', boundary: 'Only a default-disabled candidate preview is available; formal mode remains unavailable.', reopenGateIds: ['HG-04'] },
      { id: 'D0-05', outcome: 'degraded', boundary: 'Backup, keystore and cross-process write paths remain disabled pending fault-injection matrices.', reopenGateIds: ['HG-06'] },
      { id: 'D0-06', outcome: 'degraded', boundary: 'Detected versions are evidence only and do not establish a supported version range.', reopenGateIds: ['HG-02', 'HG-06'] },
      { id: 'D0-07', outcome: 'degraded', boundary: 'The repository-relative launcher is candidate-only; no installed project launcher is declared portable or trusted.', reopenGateIds: ['HG-06'] },
      { id: 'D0-08', outcome: 'degraded', boundary: 'Automatic Agent updates are disabled; update and uninstall recovery remain unverified.', reopenGateIds: ['HG-06'] }
    ],
    nextAllowedScope: 'Phase 1 local read-only candidate host and diagnostics only. Persistent project binding, configuration writes and supported-client claims remain prohibited.',
    privacy: 'This decision record contains no absolute paths, credentials, configuration contents or user source.'
  };
}

export function reuseDecisionTimestamp(previous, current) {
  const comparable = value => JSON.stringify({ ...value, generatedAt: null });
  return previous && comparable(previous) === comparable(current) ? { ...current, generatedAt: previous.generatedAt } : current;
}

function checkedOutput(value) {
  if (value !== outputPath) throw new Error(`output must be ${outputPath}`);
  const target = resolve(root, value); if (relative(root, target).startsWith('..')) throw new Error('output escaped repository'); return target;
}

function main() {
  const index = process.argv.indexOf('--output'); if (index < 0 || !process.argv[index + 1]) throw new Error(`usage: phase-0-degradation-decisions.mjs --output ${outputPath}`);
  const sourceText = readFileSync(resolve(root, inputPath), 'utf8'), evidence = JSON.parse(sourceText);
  let decisions = buildDegradationDecisions(evidence); decisions.basedOn.sha256 = sha256(sourceText);
  const target = checkedOutput(process.argv[index + 1]);
  if (existsSync(target)) { try { decisions = reuseDecisionTimestamp(JSON.parse(readFileSync(target, 'utf8')), decisions); } catch { /* replace damaged generated record */ } }
  const text = `${JSON.stringify(decisions, null, 2)}\n`; if (Buffer.byteLength(text) > 256 * 1024) throw new Error('decision record exceeds 256 KiB');
  mkdirSync(dirname(target), { recursive: true }); const temporary = `${target}.tmp-${process.pid}`; writeFileSync(temporary, text, { encoding: 'utf8', flag: 'wx' }); renameSync(temporary, target);
  process.stdout.write(`${JSON.stringify({ output: outputPath, outcome: decisions.outcome, releaseSupportedClients: [], projectConfigurationWrites: false })}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) { try { main(); } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; } }

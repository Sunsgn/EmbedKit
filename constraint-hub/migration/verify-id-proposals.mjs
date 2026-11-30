#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extractAnchoredSection, inventoryDirectory, normalizeRelativePath, normalizeText, sha256 } from '../compiler/index.mjs';

const moduleDir = dirname(fileURLToPath(import.meta.url));
const defaults = {
  baselinePath: resolve(moduleDir, 'authoritative-baseline.json'),
  registryPath: resolve(moduleDir, 'hardware-id-proposals.json'),
};
const RULE_ID = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function safeSourcePath(root, value) {
  assert(typeof value === 'string' && value.length > 0 && !isAbsolute(value) && !/^[a-zA-Z]:[\\/]/.test(value), `Unsafe source path: ${value}`);
  const normalized = normalizeRelativePath(value);
  assert(!normalized.split('/').includes('..') && !normalized.includes('\0'), `Unsafe source path: ${value}`);
  const target = resolve(root, ...normalized.split('/'));
  const fromRoot = relative(resolve(root), target);
  assert(fromRoot && !fromRoot.startsWith(`..${sep}`) && fromRoot !== '..' && !isAbsolute(fromRoot), `Source path escapes root: ${value}`);
  return { normalized, target };
}

export function extractHeadingSection(content, { headingLevel, heading }) {
  assert(Number.isInteger(headingLevel) && headingLevel >= 1 && headingLevel <= 6, 'headingLevel must be 1..6');
  assert(typeof heading === 'string' && heading.length > 0, 'heading is required');
  const marker = `${'#'.repeat(headingLevel)} ${heading}`;
  const matches = [...content.matchAll(new RegExp(`^${'#'.repeat(headingLevel)}\\s+${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'gm'))];
  assert(matches.length === 1, `Expected one exact heading, found ${matches.length}: ${marker}`);
  const start = matches[0].index;
  const bodyStart = start + matches[0][0].length;
  const next = content.slice(bodyStart).search(new RegExp(`^#{1,${headingLevel}}\\s+`, 'm'));
  const end = next < 0 ? content.length : bodyStart + next;
  return content.slice(start, end).trimEnd();
}

export async function verifyIdProposals({ authorityRoot, baselinePath = defaults.baselinePath, registryPath = defaults.registryPath }) {
  const root = resolve(authorityRoot);
  const [baseline, registry, inventory] = await Promise.all([
    readFile(resolve(baselinePath), 'utf8').then(JSON.parse),
    readFile(resolve(registryPath), 'utf8').then(JSON.parse),
    inventoryDirectory(root),
  ]);
  assert(registry.schemaVersion === 1 && ['proposal-only', 'adopted-candidate'].includes(registry.status), 'ID proposal registry contract is invalid');
  assert(inventory.fileCount === baseline.fileCount && inventory.markdownCount === baseline.markdownCount, 'Authoritative package counts changed');
  assert(inventory.aggregateSha256 === baseline.aggregateSha256 && registry.baselineAggregateSha256 === baseline.aggregateSha256, 'ID proposals are not bound to the current authoritative baseline');
  assert(Array.isArray(registry.proposals) && registry.proposals.length > 0, 'ID proposal registry is empty');
  const inventoryByPath = new Map(inventory.files.map(file => [file.path, file]));
  const ids = new Set();
  const verified = [];
  for (const proposal of registry.proposals) {
    assert(RULE_ID.test(proposal.proposedId || '') && !ids.has(proposal.proposedId), `Invalid or duplicate proposed ID: ${proposal.proposedId}`);
    ids.add(proposal.proposedId);
    assert(proposal.proposedActivationScope === 'matched-task', `${proposal.proposedId}: proposals must remain matched-task`);
    assert(['required', 'recommended', 'informational'].includes(proposal.proposedSeverity), `${proposal.proposedId}: proposal cannot introduce a blocking rule`);
    assert(Array.isArray(proposal.disciplines) && proposal.disciplines.length > 0 && proposal.disciplines.every(item => typeof item === 'string' && item.length > 0), `${proposal.proposedId}: disciplines are required`);
    assert(typeof proposal.rationale === 'string' && proposal.rationale.length > 0, `${proposal.proposedId}: rationale is required`);
    assert(Array.isArray(proposal.nonGoals) && proposal.nonGoals.length > 0, `${proposal.proposedId}: nonGoals are required`);
    assert(typeof proposal.adoptionGate === 'string' && proposal.adoptionGate.length > 0, `${proposal.proposedId}: adoptionGate is required`);
    const source = safeSourcePath(root, proposal.sourcePath);
    const inventoryFile = inventoryByPath.get(source.normalized);
    assert(inventoryFile?.sha256 === proposal.sourceSha256, `${proposal.proposedId}: source digest changed`);
    const content = normalizeText(await readFile(source.target, 'utf8'));
    const anchored = content.includes(`<a id="${proposal.proposedId}"></a>`);
    if (registry.status === 'proposal-only') assert(!anchored, `${proposal.proposedId}: source is already anchored; proposal registry must be advanced explicitly`);
    else assert(anchored, `${proposal.proposedId}: adopted candidate requires an authoritative stable anchor`);
    const section = registry.status === 'proposal-only'
      ? extractHeadingSection(content, proposal)
      : extractAnchoredSection(content, { anchor: proposal.proposedId });
    assert(!section.error, `${proposal.proposedId}: ${section.error}`);
    const quote = registry.status === 'proposal-only' ? section : section.quote;
    assert(sha256(quote) === proposal.sectionSha256, `${proposal.proposedId}: reviewed section digest changed`);
    verified.push({ proposedId: proposal.proposedId, sourcePath: source.normalized, sectionSha256: proposal.sectionSha256 });
  }
  assert(Array.isArray(registry.reviews), 'Proposal reviews must be an array');
  const perspectives = new Set(registry.reviews.map(review => review.perspective));
  for (const required of ['user', 'technical-cross-discipline', 'verification-delivery']) assert(perspectives.has(required), `Missing review perspective: ${required}`);
  assert(perspectives.size === registry.reviews.length, 'Proposal review perspectives must be unique');
  const expectedDecision = registry.status === 'proposal-only' ? 'pass-with-gate' : 'adopted-candidate';
  assert(registry.reviews.every(review => review.decision === expectedDecision && Array.isArray(review.findings) && review.findings.length > 0), 'Every proposal review must retain findings and match the registry status');
  return { schemaVersion: 1, status: registry.status, baselineAggregateSha256: inventory.aggregateSha256, proposalCount: verified.length, verified };
}

function argument(args, name) {
  const index = args.indexOf(name);
  return index < 0 ? undefined : args[index + 1];
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const root = argument(process.argv.slice(2), '--root');
    assert(root, 'Usage: verify-id-proposals.mjs --root <authoritative-package> [--baseline <file> --registry <file>]');
    const report = await verifyIdProposals({
      authorityRoot: root,
      baselinePath: argument(process.argv.slice(2), '--baseline'),
      registryPath: argument(process.argv.slice(2), '--registry'),
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

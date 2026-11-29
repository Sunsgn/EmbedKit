#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createConstraintMcpHandler } from './handler.mjs';
import { createConstraintService } from '../runtime/constraint-service.mjs';
import { loadConstraintRuntimeBundle } from '../runtime/package-loader.mjs';
import { createFullCandidatePreview, createRepresentativePreview } from '../runtime/representative-preview.mjs';
import { verifyFormalRelease } from '../release/verify-formal-release.mjs';

const SERVER_VERSION = '0.4.0-alpha.3';
const SUPPORTED_PROTOCOLS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
const MAX_MESSAGE_BYTES = 1024 * 1024;

function result(id, value) { return { jsonrpc: '2.0', id, result: value }; }
function rpcError(id, code, message, data) { return { jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data === undefined ? {} : { data }) } }; }

function parseArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (key === '--help') return { help: true };
    if (!['--authoritative-root', '--full-candidate-root', '--runtime-bundle', '--formal-release-root', '--trusted-keys'].includes(key) || !args[index + 1]) throw new Error(`Unknown or incomplete argument: ${key}`);
    options[key.slice(2)] = args[++index];
  }
  const selected = ['authoritative-root', 'full-candidate-root', 'runtime-bundle'].filter(key => options[key]);
  if (options['formal-release-root']) selected.push('formal-release-root');
  if (selected.length !== 1) throw new Error('Specify exactly one runtime source');
  if (options['formal-release-root'] && !options['trusted-keys']) throw new Error('--formal-release-root requires --trusted-keys');
  if (!options['formal-release-root'] && options['trusted-keys']) throw new Error('--trusted-keys is only valid with --formal-release-root');
  return options;
}

export async function createRuntime(options) {
  if (options['authoritative-root']) return createRepresentativePreview(options['authoritative-root']);
  if (options['full-candidate-root']) return createFullCandidatePreview(options['full-candidate-root']);
  if (options['formal-release-root']) {
    const verified = await verifyFormalRelease({ releaseRoot: options['formal-release-root'], trustedKeysPath: options['trusted-keys'] });
    return Object.freeze({
      service: createConstraintService({ manifest: verified.releaseBundle.manifest, knowledgeIndex: verified.releaseBundle.knowledgeIndex, ruleCards: verified.releaseBundle.ruleCards, routingProfile: verified.releaseBundle.routingProfile }),
      boundary: verified.boundary,
      async cleanup() {},
    });
  }
  const bundle = await loadConstraintRuntimeBundle(resolve(options['runtime-bundle']));
  const publishedRules = bundle.knowledgeIndex.rules.filter(rule => rule.status === 'published').length;
  return Object.freeze({
    service: createConstraintService({ manifest: bundle.manifest, knowledgeIndex: bundle.knowledgeIndex, ruleCards: bundle.ruleCards, routingProfile: bundle.routingProfile }),
    boundary: Object.freeze({ mode: 'verified-runtime-candidate', readOnly: true, formalRelease: false, releaseProofVerified: false, publishedRuleCount: publishedRules, totalRuleCount: bundle.knowledgeIndex.rules.length }),
    async cleanup() {},
  });
}

export function runtimeInstructions(boundary) {
  if (boundary.formalRelease) return 'Read-only verified formal constraint release.';
  if (boundary.mode === 'representative-preview') return 'Read-only representative candidate preview. Results are not a formal constraint release or execution approval.';
  if (boundary.mode === 'full-candidate-preview') return 'Read-only full candidate preview covering all reviewed stable rule IDs. Results are not a formal constraint release or execution approval.';
  return 'Read-only verified runtime candidate. A signed release proof and release approval are not available, so results are not a formal constraint release.';
}

export async function runConstraintStdioServer({ args = process.argv.slice(2), input = process.stdin, output = process.stdout, diagnostics = process.stderr } = {}) {
  const options = parseArgs(args);
  if (options.help) {
    diagnostics.write('Usage: node stdio-server.mjs (--authoritative-root <verified-root> | --full-candidate-root <verified-root> | --runtime-bundle <verified-bundle> | --formal-release-root <release-root> --trusted-keys <trusted-keys.json>)\n');
    return;
  }
  const runtime = await createRuntime(options);
  const handler = createConstraintMcpHandler(runtime.service, { transportMode: 'stdio', boundary: runtime.boundary });
  const lines = createInterface({ input, crlfDelay: Infinity, terminal: false });
  let initialized = false;
  const write = message => output.write(`${JSON.stringify(message)}\n`);
  diagnostics.write(`[constraint-hub] ready mode=${runtime.boundary.mode} readOnly=true formalRelease=${runtime.boundary.formalRelease}\n`);
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      if (Buffer.byteLength(line) > MAX_MESSAGE_BYTES) { write(rpcError(null, -32600, 'Request exceeds the 1048576-byte transport limit')); continue; }
      let request;
      try { request = JSON.parse(line); }
      catch { write(rpcError(null, -32700, 'Parse error')); continue; }
      if (!request || typeof request !== 'object' || Array.isArray(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
        if (request?.id !== undefined) write(rpcError(request.id, -32600, 'Invalid Request'));
        continue;
      }
      const hasId = typeof request.id === 'string' || typeof request.id === 'number';
      if (request.method === 'notifications/initialized') continue;
      if (!hasId) continue;
      if (request.method === 'initialize') {
        initialized = true;
        const requested = request.params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOLS.has(requested) ? requested : '2025-06-18';
        write(result(request.id, { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'embedkit-constraint-hub', version: SERVER_VERSION }, instructions: runtimeInstructions(runtime.boundary) }));
        continue;
      }
      if (!initialized) { write(rpcError(request.id, -32002, 'Server is not initialized')); continue; }
      if (request.method === 'ping') { write(result(request.id, {})); continue; }
      if (request.method === 'tools/list') { write(result(request.id, handler.listTools())); continue; }
      if (request.method === 'tools/call') {
        const name = request.params?.name, toolArgs = request.params?.arguments ?? {};
        if (typeof name !== 'string' || !toolArgs || typeof toolArgs !== 'object' || Array.isArray(toolArgs)) { write(rpcError(request.id, -32602, 'Invalid tools/call parameters')); continue; }
        write(result(request.id, await handler.callTool(name, toolArgs)));
        continue;
      }
      write(rpcError(request.id, -32601, `Method not found: ${request.method}`));
    }
  } finally {
    await runtime.cleanup();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runConstraintStdioServer().catch(error => {
    process.stderr.write(`[constraint-hub] startup failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}

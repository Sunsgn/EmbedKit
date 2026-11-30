import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const testDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(testDirectory, '../..');
const launcher = 'constraint-hub/mcp/project-server.mjs';

test('ships project-scoped MCP discovery for supported AI clients', async () => {
  const [codex, claude, gemini] = await Promise.all([
    readFile(resolve(repositoryRoot, '.codex/config.toml'), 'utf8'),
    readFile(resolve(repositoryRoot, '.mcp.json'), 'utf8').then(JSON.parse),
    readFile(resolve(repositoryRoot, '.gemini/settings.json'), 'utf8').then(JSON.parse),
  ]);

  assert.match(codex, /\[mcp_servers\.embedkit_constraints\]/);
  assert.match(codex, new RegExp(launcher.replaceAll('/', '\\/')));
  assert.deepEqual(claude.mcpServers.embedkit_constraints, { type: 'stdio', command: 'node', args: [launcher] });
  assert.deepEqual(gemini.mcpServers.embedkit_constraints, { command: 'node', args: [launcher], timeout: 30000, trust: false });
  assert.doesNotMatch(JSON.stringify({ codex, claude, gemini }), /[A-Za-z]:[\\/]/, 'Project MCP configuration must not bind to one installation path');
});

test('project launcher resolves the bundled authority without installation paths', { timeout: 30_000 }, async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'embedkit-project-mcp-'));
  const child = spawn(process.execPath, [resolve(repositoryRoot, launcher)], {
    cwd: repositoryRoot,
    env: { ...process.env, TEMP: temporary, TMP: temporary },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const iterator = lines[Symbol.asyncIterator]();
  try {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'project-config-test', version: '1' } } })}\n`);
    const initialized = JSON.parse((await iterator.next()).value);
    assert.equal(initialized.result.serverInfo.name, 'embedkit-constraint-hub');
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'constraints_package_status', arguments: {} } })}\n`);
    const status = JSON.parse((await iterator.next()).value);
    assert.equal(status.result.structuredContent.ruleCount, 25);
    assert.equal(status.result._meta.constraintHubBoundary.formalRelease, false);
    child.stdin.end();
    assert.equal((await once(child, 'exit'))[0], 0);
    assert.deepEqual(await readdir(temporary), []);
  } finally {
    if (child.exitCode === null) child.kill();
    await rm(temporary, { recursive: true, force: true });
  }
});

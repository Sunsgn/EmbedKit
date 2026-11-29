import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { compileKnowledgePackage } from '../compiler/index.mjs';
import { createRuntime, runtimeInstructions } from '../mcp/stdio-server.mjs';

const testDirectory = dirname(fileURLToPath(import.meta.url));
const hubRoot = resolve(testDirectory, '..');
const repositoryRoot = resolve(hubRoot, '..');
const serverPath = resolve(hubRoot, 'mcp/stdio-server.mjs');

function primaryCheckoutRoot(worktreeRoot) {
  const gitEntry = resolve(worktreeRoot, '.git');
  if (statSync(gitEntry).isDirectory()) return worktreeRoot;
  const gitDirectory = readFileSync(gitEntry, 'utf8').match(/^gitdir:\s*(.+)\s*$/i)?.[1];
  assert.ok(gitDirectory, 'Worktree .git file does not identify its Git directory');
  return resolve(gitDirectory, '../../..');
}

const authoritativeRoot = resolve(primaryCheckoutRoot(repositoryRoot), 'docs/嵌入式开发/V6.0_本地启动包/out/最终版/AI嵌入式全栈开发约束');

function createResponseReader(stream) {
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  const iterator = lines[Symbol.asyncIterator]();
  return async function read() {
    const next = await iterator.next();
    assert.equal(next.done, false, 'MCP server closed stdout before returning a response');
    return JSON.parse(next.value);
  };
}

test('serves the representative candidate through a resilient read-only stdio MCP transport', { timeout: 30_000 }, async () => {
  const temporaryParent = mkdtempSync(join(tmpdir(), 'embedkit-stdio-test-'));
  const child = spawn(process.execPath, [serverPath, '--authoritative-root', authoritativeRoot], {
    cwd: repositoryRoot,
    env: { ...process.env, TEMP: temporaryParent, TMP: temporaryParent },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const stderr = [];
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => stderr.push(chunk));
  const read = createResponseReader(child.stdout);
  const send = value => child.stdin.write(`${typeof value === 'string' ? value : JSON.stringify(value)}\n`);
  let id = 0;
  const request = async (method, params = undefined) => {
    const requestId = ++id;
    send({ jsonrpc: '2.0', id: requestId, method, ...(params === undefined ? {} : { params }) });
    const response = await read();
    assert.equal(response.id, requestId);
    return response;
  };

  try {
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const beforeInitialize = await request('tools/list');
    assert.equal(beforeInitialize.error.code, -32002);

    const initialized = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'constraint-hub-test', version: '1.0.0' } });
    assert.equal(initialized.result.serverInfo.name, 'embedkit-constraint-hub');
    assert.match(initialized.result.instructions, /representative candidate preview/i);
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });

    const listed = await request('tools/list');
    assert.deepEqual(listed.result.tools.map(tool => tool.name), [
      'constraints_package_status',
      'constraints_begin_task',
      'constraints_get_rule_details',
      'constraints_get_task_page',
      'constraints_close_task',
    ]);

    const status = await request('tools/call', { name: 'constraints_package_status', arguments: {} });
    assert.equal(status.result.structuredContent.ruleCount, 10);
    assert.equal(status.result._meta.constraintHubTransport.mode, 'stdio');
    assert.equal(status.result._meta.constraintHubBoundary.mode, 'representative-preview');
    assert.equal(status.result._meta.constraintHubBoundary.formalRelease, false);
    assert.equal(status.result._meta.constraintHubBoundary.authoritativeFileCount, 98);
    assert.equal(status.result._meta.constraintHubBoundary.authoritativeMarkdownCount, 86);

    const begun = await request('tools/call', {
      name: 'constraints_begin_task',
      arguments: {
        task: 'Implement an embedded UART firmware driver',
        requestedDisciplines: ['software'],
        platform: 'rtos',
        budgetProfile: 'economy',
      },
    });
    const task = begun.result.structuredContent;
    for (const ruleId of ['PLAN-GATE-001', 'AUTH-SCOPE-001', 'SW-RESOURCE-001']) assert.ok(task.matchedRuleIds.includes(ruleId));

    const details = await request('tools/call', {
      name: 'constraints_get_rule_details',
      arguments: { sessionId: task.sessionId, ruleIds: ['SW-RESOURCE-001'] },
    });
    assert.equal(details.result.structuredContent.details[0].id, 'SW-RESOURCE-001');

    const unknown = await request('tools/call', { name: 'constraints_unknown', arguments: {} });
    assert.equal(unknown.result.isError, true);
    assert.equal(unknown.result.structuredContent.code, 'unknown-tool');
    assert.deepEqual((await request('ping')).result, {});

    send('{bad json');
    const parseFailure = await read();
    assert.equal(parseFailure.id, null);
    assert.equal(parseFailure.error.code, -32700);

    const closed = await request('tools/call', { name: 'constraints_close_task', arguments: { sessionId: task.sessionId } });
    assert.equal(closed.result.structuredContent.closed, true);
    child.stdin.end();
    const [exitCode] = await once(child, 'exit');
    assert.equal(exitCode, 0, stderr.join(''));
    assert.match(stderr.join(''), /mode=representative-preview/);
    assert.deepEqual(readdirSync(temporaryParent), [], 'Representative preview left temporary output behind');
  } finally {
    if (child.exitCode === null) child.kill();
    rmSync(temporaryParent, { recursive: true, force: true });
  }
});

test('does not infer a formal release from published rules without release proof', async () => {
  const temporaryRoot = mkdtempSync(join(tmpdir(), 'embedkit-runtime-boundary-'));
  try {
    const runtimeDirectory = resolve(temporaryRoot, 'runtime');
    await compileKnowledgePackage({
      sourceDir: resolve(hubRoot, 'tests/fixtures/source'),
      manifestPath: resolve(hubRoot, 'manifest.json'),
      outputDir: runtimeDirectory,
    });
    const runtime = await createRuntime({ 'runtime-bundle': runtimeDirectory });
    assert.equal(runtime.boundary.mode, 'verified-runtime-candidate');
    assert.equal(runtime.boundary.formalRelease, false);
    assert.equal(runtime.boundary.releaseProofVerified, false);
    assert.match(runtimeInstructions(runtime.boundary), /signed release proof/i);
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

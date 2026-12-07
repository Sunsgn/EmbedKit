import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { createAiCliService } from './ai-cli-service.js';

test('runs a registered AI CLI with stdin, shell disabled and the authorized directory', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'embedkit-ai-cli-'));
  const calls = [];
  const processSpawner = (executable, args, options) => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => child.emit('close', 1); calls.push({ executable, args, options, child });
    if (args[0] === '--version') queueMicrotask(() => { child.stdout.write('Test CLI 1.2.3'); child.emit('close', 0); });
    else { let prompt = ''; child.stdin.on('data', chunk => { prompt += chunk.toString(); }); child.stdin.on('finish', () => queueMicrotask(() => { child.stdout.write(JSON.stringify({ session: 'vendor-1', answer: `reply:${prompt}` })); child.emit('close', 0); })); }
    return child;
  };
  const adapter = { id: 'test-cli', name: 'Test CLI', versionArgs: ['--version'], resolve: async () => 'test-cli', args: session => ['chat', ...(session.vendorSessionId ? ['--resume', session.vendorSessionId] : []), '-'], parse: output => { const value = JSON.parse(output); return { vendorSessionId: value.session, content: value.answer }; } };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: directory }), adapters: [adapter], processSpawner, platform: 'test', timeoutMs: 1000 });
  try {
    const tools = await service.detectTools(); assert.deepEqual(tools.tools, [{ id: 'test-cli', name: 'Test CLI', available: true, version: 'Test CLI 1.2.3' }]);
    const session = await service.createSession({ toolId: 'test-cli', directorySelectionId: 'selection-1' });
    const result = await service.sendMessage(session.id, 'inspect this project');
    assert.equal(result.message.content, 'reply:inspect this project'); assert.equal(result.session.turnCount, 1);
    assert.equal(calls[1].options.cwd, directory); assert.equal(calls[1].options.shell, false); assert.equal(calls[1].args.includes('inspect this project'), false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('uses a persistent project binding without requiring another directory selection', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'embedkit-ai-cli-binding-'));
  const adapter = { id: 'test-cli', name: 'Test CLI', versionArgs: ['--version'], resolve: async () => 'test-cli', args: () => [], parse: output => ({ content: output }) };
  const processSpawner = () => { const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => child.emit('close', 1); queueMicrotask(() => { child.stdout.write('test-cli 1.0'); child.emit('close', 0); }); return child; };
  const service = createAiCliService({ getDirectorySelection: () => { throw new Error('short-lived selection should not be used'); }, resolveProjectBinding: async id => ({ bindingId: id, path: directory }), adapters: [adapter], processSpawner, platform: 'test' });
  try {
    const session = await service.createSession({ toolId: 'test-cli', projectBindingId: 'binding-1' });
    assert.equal(session.toolId, 'test-cli');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('rejects oversized prompts before starting a process', async () => {
  const adapter = { id: 'test-cli', name: 'Test CLI', versionArgs: [], resolve: async () => 'test-cli', args: () => [], parse: () => ({ content: 'ok' }) };
  const processSpawner = () => { const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => {}; queueMicrotask(() => child.emit('close', 0)); return child; };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: process.cwd() }), adapters: [adapter], processSpawner, platform: 'test' });
  await service.detectTools(); const session = await service.createSession({ toolId: 'test-cli', directorySelectionId: 'selection-1' });
  await assert.rejects(() => service.sendMessage(session.id, 'x'.repeat(16_001)), /1-16000/);
});

test('switches tools by reusing an authorized session directory', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'embedkit-ai-switch-'));
  const adapters = ['codex', 'claude'].map(id => ({ id, name: id, versionArgs: ['--version'], resolve: async () => id, args: () => [], parse: () => ({ content: 'ok' }) }));
  const processSpawner = () => { const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => {}; queueMicrotask(() => child.emit('close', 0)); return child; };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: directory }), adapters, processSpawner, platform: 'test' });
  try {
    await service.detectTools();
    const first = await service.createSession({ toolId: 'codex', directorySelectionId: 'selection-1' });
    const switched = await service.createSession({ toolId: 'claude', sourceSessionId: first.id });
    assert.equal(switched.toolId, 'claude');
    assert.equal(switched.state, 'ready');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('stops a CLI response that exceeds the byte limit in one chunk', async () => {
  const adapter = { id: 'test-cli', name: 'Test CLI', versionArgs: [], resolve: async () => 'test-cli', args: () => [], parse: output => ({ content: output }) };
  let call = 0, killed = false;
  const processSpawner = () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => { killed = true; child.emit('close', 1); };
    queueMicrotask(() => { if (call++ === 0) child.emit('close', 0); else child.stdout.write(Buffer.alloc(1024 * 1024 + 1)); });
    return child;
  };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: process.cwd() }), adapters: [adapter], processSpawner, platform: 'test', timeoutMs: 1000 });
  await service.detectTools(); const session = await service.createSession({ toolId: 'test-cli', directorySelectionId: 'selection-1' });
  await assert.rejects(() => service.sendMessage(session.id, 'inspect'), /exceeded 1048576 bytes/);
  assert.equal(killed, true);
});

test('classifies execution timeout and keeps the session reusable', async () => {
  const adapter = { id: 'test-cli', name: 'Test CLI', versionArgs: [], resolve: async () => 'test-cli', args: () => [], parse: output => ({ content: output }) };
  let call = 0, killed = false;
  const processSpawner = () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = () => { killed = true; child.emit('close', 1); };
    const current = call++;
    queueMicrotask(() => {
      if (current === 0) child.emit('close', 0);
      if (current === 2) { child.stdout.write('recovered'); child.emit('close', 0); }
    });
    return child;
  };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: process.cwd() }), adapters: [adapter], processSpawner, platform: 'test', timeoutMs: 5 });
  await service.detectTools(); const session = await service.createSession({ toolId: 'test-cli', directorySelectionId: 'selection-1' });
  await assert.rejects(() => service.sendMessage(session.id, 'long task'), error => error.code === 'AI_CLI_TIMEOUT' && error.statusCode === 504 && error.recoverable === true);
  assert.equal(killed, true); assert.equal(service.publicSession(service.getSession(session.id)).state, 'ready');
  const recovered = await service.sendMessage(session.id, 'narrow follow-up');
  assert.equal(recovered.message.content, 'recovered'); assert.equal(recovered.session.turnCount, 1);
});

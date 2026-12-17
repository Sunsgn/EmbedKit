import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { mkdir, mkdtemp, realpath, rm, unlink, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { createAiCliService, defaultAiCliAdapters, DEFAULT_AI_CLI_IDLE_TIMEOUT_MS, MAX_AI_CLI_ADDITIONAL_DIRECTORIES, resolveAiCliArgs } from './ai-cli-service.js';
import { readCodexCachedModels, readCodexConfiguredModel, readCodexConfiguredProvider, readCodexTurnModel } from './codex-session-model.js';

test('reads only visible, valid Codex cached model IDs and degrades on invalid caches', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-codex-model-cache-'));
  const cache = join(root, 'models_cache.json');
  try {
    await writeFile(cache, JSON.stringify({ models: [
      { slug: 'gateway/model-a', visibility: 'list' },
      { slug: 'hidden-model', visibility: 'hide' },
      { slug: 'gateway/model-a', visibility: 'list' },
      { slug: 'bad model', visibility: 'list' },
    ] }));
    assert.deepEqual(await readCodexCachedModels(cache), ['gateway/model-a']);
    await writeFile(cache, '{broken');
    assert.deepEqual(await readCodexCachedModels(cache), []);
    await writeFile(cache, 'x'.repeat(2 * 1024 * 1024 + 1));
    assert.deepEqual(await readCodexCachedModels(cache), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('identifies a configured Codex provider without exposing its gateway settings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-codex-provider-'));
  const config = join(root, 'config.toml');
  try {
    await writeFile(config, 'model_provider = "gateway"\nmodel = "gateway/model-a"\n[model_providers.gateway]\nbase_url = "https://example.invalid"');
    assert.equal(await readCodexConfiguredProvider(config), 'gateway');
    await writeFile(config, 'profile = "other"\nmodel_provider = "gateway"');
    assert.equal(await readCodexConfiguredProvider(config), '');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('lists cached Codex models for a custom provider without treating login status as availability', async () => {
  const adapter = { ...defaultAiCliAdapters.find(item => item.id === 'codex'), resolve: async () => 'codex', readConfiguredModel: async () => 'gateway/model-a', readConfiguredProvider: async () => 'gateway', readCachedModels: async () => ['gateway/model-a', 'gateway/model-b'] };
  const processSpawner = () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => child.emit('close', 1);
    queueMicrotask(() => { child.stdout.write('codex-cli 0.177.3'); child.emit('close', 0); });
    return child;
  };
  const service = createAiCliService({ adapters: [adapter], processSpawner, platform: 'test' });
  const { tools } = await service.detectTools();
  assert.equal(tools[0].customProvider, true);
  assert.deepEqual(tools[0].availableModels, ['gateway/model-a', 'gateway/model-b']);
  assert.equal(tools[0].modelCatalogSource, 'local-cache');
  assert.equal(tools[0].configuredModel, 'gateway/model-a');
});

test('defaults AI CLI inactivity monitoring to thirty minutes', () => {
  assert.equal(DEFAULT_AI_CLI_IDLE_TIMEOUT_MS, 30 * 60 * 1000);
});

test('reads the top-level Codex model and observes the matching turn model separately', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-codex-model-'));
  try {
    const config = join(root, 'config.toml');
    const day = join(root, '2026', '01', '05');
    await mkdir(day, { recursive: true });
    await writeFile(config, 'model = "configured-model" # default\r\n[profiles.other]\nmodel = "other"');
    assert.equal(await readCodexConfiguredModel(config), 'configured-model');
    await writeFile(config, 'profile = "other"\nmodel = "configured-model"\n[profiles.other]\nmodel = "other"');
    assert.equal(await readCodexConfiguredModel(config), '');
    const thread = '7f21862b-f8f2-420b-8991-89bf730e4fa9';
    await writeFile(join(day, `rollout-fixture-${thread}.jsonl`), [
      JSON.stringify({ type: 'turn_context', timestamp: '2026-01-05T09:00:00.000Z', payload: { model: 'older-model' } }),
      JSON.stringify({ type: 'turn_context', timestamp: '2026-01-05T10:00:00.000Z', payload: { model: 'actual-model' } }),
    ].join('\n'));
    const context = { createdAt: '2026-01-05T09:00:00Z', startedAt: '2026-01-05T09:59:59Z', sessionsDirectory: root };
    assert.equal(await readCodexTurnModel(thread, context), 'actual-model');
    assert.equal(await readCodexTurnModel(thread, { ...context, startedAt: '2026-01-05T11:00:00Z' }), '');
    assert.equal(await readCodexTurnModel('../foreign', context), '');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('finds the OpenCode npm executable from a Windows PATH directory', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'embedkit-opencode-path-'));
  const executable = join(directory, 'node_modules', 'opencode-ai', 'bin', 'opencode.exe');
  const originalPath = process.env.PATH;
  try {
    await mkdir(join(directory, 'node_modules', 'opencode-ai', 'bin'), { recursive: true });
    await writeFile(executable, 'fixture');
    process.env.PATH = directory;
    const adapter = defaultAiCliAdapters.find(item => item.id === 'opencode');
    assert.equal(await adapter.resolve('win32'), executable);
  } finally {
    process.env.PATH = originalPath;
    await rm(directory, { recursive: true, force: true });
  }
});

test('finds and invokes the Windows npm command shim for OpenCode', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'embedkit-opencode-shim-'));
  const executable = join(directory, 'opencode.cmd');
  const originalPath = process.env.PATH;
  const calls = [];
  try {
    await writeFile(executable, '@echo off\r\n');
    process.env.PATH = directory;
    const adapter = defaultAiCliAdapters.find(item => item.id === 'opencode');
    const processSpawner = (command, args, options) => {
      const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => child.emit('close', 1);
      calls.push({ command, args, options });
      queueMicrotask(() => { child.stdout.write('OpenCode 1.2.3'); child.emit('close', 0); });
      return child;
    };
    const service = createAiCliService({ adapters: [adapter], processSpawner, platform: 'win32' });
    assert.deepEqual((await service.detectTools()).tools.map(({ credential: _credential, ...tool }) => tool), [{ id: 'opencode', name: 'OpenCode CLI', available: true, version: 'OpenCode 1.2.3', officialAuth: true }]);
    assert.equal(calls[0].command, process.env.ComSpec || 'cmd.exe');
    assert.deepEqual(calls[0].args.slice(0, 4), ['/d', '/s', '/c', executable]);
    assert.equal(calls[0].options.shell, false);
  } finally {
    process.env.PATH = originalPath;
    await rm(directory, { recursive: true, force: true });
  }
});

test('maps OpenCode model, resume and explicit elevated access to verified CLI arguments', () => {
  const adapter = defaultAiCliAdapters.find(item => item.id === 'opencode');
  const session = { cwd: 'D:\\project', vendorSessionId: 'session-1', accessMode: 'workspace-write', model: 'provider/model-1' };
  const normalArgs = resolveAiCliArgs(adapter, session, 'inspect project');
  assert.deepEqual(normalArgs, ['run', '--format', 'json', '--model', 'provider/model-1', '--session', 'session-1', '--dir', 'D:\\project', 'inspect project']);
  assert.equal(normalArgs.includes('--auto'), false);
  const elevatedArgs = resolveAiCliArgs(adapter, { ...session, accessMode: 'elevated' }, 'inspect project');
  assert.deepEqual(elevatedArgs.slice(-2), ['--auto', 'inspect project']);
});

test('parses OpenCode 1.19 JSON events and retains the vendor session ID', () => {
  const adapter = defaultAiCliAdapters.find(item => item.id === 'opencode');
  const output = [
    JSON.stringify({ type: 'step_start', timestamp: 1, sessionID: 'ses-1', part: { type: 'step-start' } }),
    JSON.stringify({ type: 'text', timestamp: 2, sessionID: 'ses-1', part: { type: 'text', text: 'first result' } }),
    JSON.stringify({ type: 'text', timestamp: 3, sessionID: 'ses-1', part: { type: 'text', text: 'second result' } }),
  ].join('\n');
  assert.deepEqual(adapter.parse(output), { vendorSessionId: 'ses-1', content: 'first result\n\nsecond result' });
});

test('records the actual OpenCode provider-qualified model from run evidence', () => {
  const adapter = defaultAiCliAdapters.find(item => item.id === 'opencode');
  const output = [
    JSON.stringify({ type: 'step_start', sessionID: 'ses-qwen', part: { type: 'step-start', providerID: 'ebest-qwen', modelID: 'qwen3.6-35b-a3b' } }),
    JSON.stringify({ type: 'text', sessionID: 'ses-qwen', part: { type: 'text', text: 'result' } }),
  ].join('\n');
  assert.deepEqual(adapter.parse(output), { vendorSessionId: 'ses-qwen', content: 'result', actualModel: 'ebest-qwen/qwen3.6-35b-a3b' });
});

test('runs OpenCode with a parameterized prompt, JSON output and shell disabled', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'embedkit-opencode-run-'));
  const adapter = defaultAiCliAdapters.find(item => item.id === 'opencode');
  const calls = [];
  let invocation = 0;
  const processSpawner = (executable, args, options) => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => child.emit('close', 1);
    let input = '';
    child.stdin.on('data', chunk => { input += chunk.toString(); });
    calls.push({ executable, args, options, child, input: () => input });
    queueMicrotask(() => {
      if (invocation++ === 0) child.stdout.write('1.19.0');
      else if (args[0] === 'models') child.stdout.write('provider/model-1\nebest-qwen/qwen3.6-35b-a3b\n');
      else {
        child.stdout.write(`${JSON.stringify({ type: 'step_start', sessionID: 'ses-live', part: { type: 'step-start' } })}\n`);
        child.stdout.write(`${JSON.stringify({ type: 'text', sessionID: 'ses-live', part: { type: 'text', text: 'OpenCode result' } })}\n`);
      }
      child.emit('close', 0);
    });
    return child;
  };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: directory }), adapters: [adapter], processSpawner, platform: 'test', idleTimeoutMs: 60_000 });
  try {
    const tools = await service.detectTools();
    assert.deepEqual(tools.tools.map(({ credential: _credential, ...tool }) => tool), [{ id: 'opencode', name: 'OpenCode CLI', available: true, version: '1.19.0', officialAuth: true }]);
    const discovery = await service.discoverModels('opencode');
    assert.deepEqual(discovery.models, ['provider/model-1', 'ebest-qwen/qwen3.6-35b-a3b']);
    assert.equal(discovery.command, 'models');
    assert.match(discovery.stdout, /ebest-qwen\/qwen3\.6-35b-a3b/);
    const session = await service.createSession({ toolId: 'opencode', directorySelectionId: 'selection-1', model: 'provider/model-1' });
    const result = await service.sendMessage(session.id, 'inspect this project');
    assert.equal(result.message.content, 'OpenCode result');
    assert.equal(service.getSession(session.id).vendorSessionId, 'ses-live');
    assert.deepEqual(calls[2].args.slice(0, 5), ['run', '--format', 'json', '--model', 'provider/model-1']);
    assert.equal(calls[2].args.at(-2), directory);
    assert.match(calls[2].args.at(-1), /^inspect this project/);
    assert.equal(calls[2].options.shell, false);
    assert.equal(calls[2].input(), '');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('uses OpenCode official auth status and launches the official login terminal', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'embedkit-opencode-auth-'));
  const executable = join(directory, 'opencode.cmd');
  const originalPath = process.env.PATH;
  const adapter = defaultAiCliAdapters.find(item => item.id === 'opencode');
  const calls = Array();
  const processSpawner = (command, args, options) => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => child.emit('close', 1); child.unref = () => { child.unrefCalled = true; };
    calls.push({ command, args, options, child });
    queueMicrotask(() => {
      if (args.includes('--version')) { child.stdout.write('1.19.0'); child.emit('close', 0); }
      else if (args.includes('list')) { child.stdout.write('Credentials \u001b[90mauth.json\u001b[0m\n0 credentials\nEnvironment\nOpenAI OPENAI_API_KEY\n'); child.emit('close', 0); }
    });
    return child;
  };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: directory }), adapters: [adapter], processSpawner, platform: 'win32' });
  try {
    await writeFile(executable, '@echo off\r\n');
    process.env.PATH = directory;
    const status = await service.inspectOfficialAuth('opencode');
    assert.equal(status.command, 'auth list');
    assert.equal(status.exitCode, 0);
    assert.match(status.stdout, /OPENAI_API_KEY/);
    assert.equal(status.stdout.includes('\u001b'), false);
    const launched = await service.launchOfficialAuth('opencode');
    assert.equal(launched.command, 'auth login');
    assert.deepEqual(calls.at(-1).args.slice(-2), ['auth', 'login']);
    assert.equal(calls.at(-1).options.shell, false);
    assert.equal(calls.at(-1).options.windowsHide, false);
    assert.equal(calls.at(-1).child.unrefCalled, true);
  } finally {
    process.env.PATH = originalPath;
    await rm(directory, { recursive: true, force: true });
  }
});

test('registers each bundled AI CLI official authentication commands and UI-selectable credentials', () => {
  assert.deepEqual(defaultAiCliAdapters.map(adapter => ({ id: adapter.id, status: adapter.authStatusArgs, login: adapter.authLoginArgs, providers: adapter.credentialProviders.map(provider => provider.id) })), [
    { id: 'codex', status: ['login', 'status'], login: ['login'], providers: ['openai'] },
    { id: 'claude', status: ['auth', 'status', '--text'], login: ['auth', 'login'], providers: ['anthropic'] },
    { id: 'opencode', status: ['auth', 'list'], login: ['auth', 'login'], providers: ['opencode', 'openai', 'anthropic', 'google', 'openrouter', 'groq', 'mistral', 'xai', 'zhipuai', 'alibaba-cn', 'deepseek', 'moonshotai-cn', 'siliconflow-cn', 'minimax-cn', 'volcengine', 'stepfun', 'modelscope', 'xiaomi'] },
  ]);
});

test('maps explicit workspace write access to each supported CLI without disabling sandbox boundaries', () => {
  const session = { cwd: process.cwd(), vendorSessionId: '', accessMode: 'workspace-write' };
  const codexArgs = defaultAiCliAdapters.find(item => item.id === 'codex').args(session);
  const claudeArgs = defaultAiCliAdapters.find(item => item.id === 'claude').args(session);
  assert.deepEqual(codexArgs.slice(codexArgs.indexOf('--sandbox'), codexArgs.indexOf('--sandbox') + 2), ['--sandbox', 'workspace-write']);
  assert.deepEqual(claudeArgs.slice(claudeArgs.indexOf('--permission-mode'), claudeArgs.indexOf('--permission-mode') + 2), ['--permission-mode', 'acceptEdits']);
  assert.equal(codexArgs.includes('danger-full-access'), false); assert.equal(claudeArgs.includes('--dangerously-skip-permissions'), false);
});

test('maps elevated access to each CLI high-permission mode', () => {
  const session = { cwd: process.cwd(), vendorSessionId: '', accessMode: 'elevated' };
  const codexAdapter = defaultAiCliAdapters.find(item => item.id === 'codex'), claudeAdapter = defaultAiCliAdapters.find(item => item.id === 'claude');
  const codexArgs = resolveAiCliArgs(codexAdapter, session), claudeArgs = resolveAiCliArgs(claudeAdapter, session);
  assert.deepEqual(codexArgs.slice(codexArgs.indexOf('--sandbox'), codexArgs.indexOf('--sandbox') + 2), ['--sandbox', 'danger-full-access']);
  assert.deepEqual(claudeArgs.slice(claudeArgs.indexOf('--permission-mode'), claudeArgs.indexOf('--permission-mode') + 2), ['--permission-mode', 'bypassPermissions']);
});

test('passes an explicit structured model ID to each supported CLI', () => {
  const codex = defaultAiCliAdapters.find(item => item.id === 'codex');
  const claude = defaultAiCliAdapters.find(item => item.id === 'claude');
  const session = { cwd: process.cwd(), vendorSessionId: '', accessMode: 'workspace-write', model: 'vendor/model-1.2' };
  assert.deepEqual(codex.args(session).slice(0, 3), ['exec', '--model', 'vendor/model-1.2']);
  assert.deepEqual(claude.args(session).slice(3, 5), ['--model', 'vendor/model-1.2']);
  assert.deepEqual(codex.args({ ...session, vendorSessionId: 'thread-1' }).slice(0, 4), ['exec', 'resume', '--model', 'vendor/model-1.2']);
});

test('passes bounded additional project directories to Codex and Claude without changing the primary cwd', () => {
  const session = { cwd: 'D:\\primary', additionalCwds: ['D:\\shared-a', 'E:\\shared-b'], vendorSessionId: '', accessMode: 'workspace-write', model: '' };
  const codexArgs = resolveAiCliArgs(defaultAiCliAdapters.find(item => item.id === 'codex'), session);
  const claudeArgs = resolveAiCliArgs(defaultAiCliAdapters.find(item => item.id === 'claude'), session);
  assert.deepEqual(codexArgs.slice(0, 4), ['--add-dir', 'D:\\shared-a', '--add-dir', 'E:\\shared-b']);
  assert.equal(codexArgs[4], 'exec');
  const resumedCodexArgs = resolveAiCliArgs(defaultAiCliAdapters.find(item => item.id === 'codex'), { ...session, vendorSessionId: 'thread-1' });
  assert.deepEqual(resumedCodexArgs.slice(0, 5), ['--add-dir', 'D:\\shared-a', '--add-dir', 'E:\\shared-b', 'exec']);
  assert.deepEqual(claudeArgs.slice(claudeArgs.indexOf('--add-dir'), claudeArgs.indexOf('--permission-mode')), ['--add-dir', 'D:\\shared-a', 'E:\\shared-b']);
  assert.deepEqual(codexArgs.slice(codexArgs.indexOf('-C'), codexArgs.indexOf('-C') + 2), ['-C', 'D:\\primary']);
});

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
  const service = createAiCliService({ getDirectorySelection: () => ({ path: directory }), adapters: [adapter], processSpawner, platform: 'test', idleTimeoutMs: 60_000 });
  try {
    const tools = await service.detectTools(); assert.deepEqual(tools.tools, [{ id: 'test-cli', name: 'Test CLI', available: true, version: 'Test CLI 1.2.3', credential: { state: 'unknown', method: 'unknown', source: 'CLI 未声明可配置凭据', configurable: false, providers: Array() } }]);
    const session = await service.createSession({ toolId: 'test-cli', directorySelectionId: 'selection-1' });
    const result = await service.sendMessage(session.id, 'inspect this project');
    assert.match(result.message.content, /^reply:inspect this project/); assert.equal(result.session.turnCount, 1);
    assert.equal(result.session.cwd, directory);
    assert.deepEqual(result.session.execution, { transport: 'local-agent-cli', interactive: false, approvalPolicy: 'never', sandbox: 'workspace-write' });
    assert.equal(session.accessMode, 'workspace-write');
    assert.equal(calls[1].options.cwd, directory); assert.equal(calls[1].options.shell, false); assert.equal(calls[1].args.includes('inspect this project'), false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('rescans a selected AI CLI when a cached startup probe was temporarily unavailable', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'embedkit-ai-cli-retry-'));
  let resolveCalls = 0;
  const adapter = {
    id: 'test-cli', name: 'Test CLI', versionArgs: ['--version'],
    resolve: async () => (++resolveCalls === 1 ? null : 'test-cli'),
    buildArgs: () => [], parse: () => ({ content: 'ok' }),
  };
  const processSpawner = () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => child.emit('close', 1);
    queueMicrotask(() => { child.stdout.write('Test CLI 1.2.3'); child.emit('close', 0); });
    return child;
  };
  const service = createAiCliService({
    getDirectorySelection: () => ({ path: directory }),
    adapters: [adapter], processSpawner, platform: 'test',
  });
  try {
    assert.equal((await service.detectTools()).tools[0].available, false);
    const session = await service.createSession({ toolId: 'test-cli', directorySelectionId: 'selection-1' });
    assert.equal(session.toolId, 'test-cli');
    assert.equal(resolveCalls, 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('classifies a selected AI CLI that remains unavailable after rescan', async () => {
  const adapter = { id: 'missing-cli', name: 'Missing CLI', versionArgs: ['--version'], resolve: async () => null };
  const service = createAiCliService({ adapters: [adapter], platform: 'test' });
  await service.detectTools();
  await assert.rejects(
    service.createSession({ toolId: 'missing-cli', directorySelectionId: 'selection-1' }),
    error => error.code === 'AI_CLI_TOOL_MISSING' && error.statusCode === 404 && error.recoverable === true,
  );
});

test('keeps multiple provider API keys in Agent memory and injects only the selected CLI process', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'embedkit-ai-cli-key-'));
  const calls = Array(); let invocation = 0;
  const adapter = { id: 'key-cli', name: 'Key CLI', versionArgs: ['--version'], credentialProviders: [{ id: 'test', name: 'Test', environmentVariable: 'TEST_AI_API_KEY' }, { id: 'second', name: 'Second', environmentVariable: 'SECOND_AI_API_KEY' }], resolve: async () => 'key-cli', args: () => ['run'], parse: output => ({ content: output }) };
  const processSpawner = (_executable, _args, options) => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => child.emit('close', 1); calls.push(options);
    queueMicrotask(() => { child.stdout.write(invocation++ === 0 ? '1.0' : 'ok'); child.emit('close', 0); });
    return child;
  };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: directory }), adapters: [adapter], processSpawner, platform: 'test' });
  try {
    await service.detectTools();
    const configured = await service.configureCredential('key-cli', { providerId: 'test', apiKey: 'secret-test-key' });
    await service.configureCredential('key-cli', { providerId: 'second', apiKey: 'secret-second-key' });
    assert.equal(configured.credential.state, 'configured');
    assert.match(configured.credential.providers[0].fingerprint, /^sha256:[a-f0-9]{12}$/);
    assert.equal(JSON.stringify(configured).includes('secret-test-key'), false);
    const session = await service.createSession({ toolId: 'key-cli', directorySelectionId: 'selection-1' });
    await service.sendMessage(session.id, 'test');
    assert.equal(calls.at(-1).env.TEST_AI_API_KEY, 'secret-test-key');
    assert.equal(calls.at(-1).env.SECOND_AI_API_KEY, 'secret-second-key');
    const cleared = await service.configureCredential('key-cli', { providerId: 'test', apiKey: '' });
    assert.equal(cleared.credential.state, 'configured');
    assert.equal(cleared.credential.providers.find(item => item.id === 'test').state, 'missing');
    assert.equal(cleared.credential.providers.find(item => item.id === 'second').state, 'configured');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('injects an OpenCode provider key while discovering that provider models', async () => {
  const calls = Array();
  const adapter = {
    id: 'opencode-test', name: 'OpenCode Test', versionArgs: ['--version'], modelArgs: ['models'],
    credentialProviders: [{ id: 'zhipuai', name: '智谱 AI', environmentVariable: 'ZHIPU_API_KEY' }],
    resolve: async () => 'opencode-test', args: () => ['run'], parse: output => ({ content: output }),
  };
  const processSpawner = (_executable, args, options) => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => child.emit('close', 1);
    calls.push({ args, options });
    queueMicrotask(() => { child.stdout.write(args[0] === 'models' ? 'zhipuai/glm-4.5\n' : '1.0.0'); child.emit('close', 0); });
    return child;
  };
  const service = createAiCliService({ adapters: [adapter], processSpawner, platform: 'test', idleTimeoutMs: 60_000 });
  await service.configureCredential('opencode-test', { providerId: 'zhipuai', apiKey: 'zhipu-secret' });
  const result = await service.discoverModels('opencode-test');
  assert.deepEqual(result.models, ['zhipuai/glm-4.5']);
  assert.equal(calls.find(call => call.args[0] === 'models').options.env.ZHIPU_API_KEY, 'zhipu-secret');
});

test('restores persisted provider credentials in a new Local Agent service instance', async () => {
  let persisted = new Map();
  const credentialStore = {
    load: async () => new Map(persisted),
    save: async credentials => { persisted = new Map(credentials); },
  };
  const adapter = {
    id: 'persistent-cli', name: 'Persistent CLI', versionArgs: ['--version'],
    credentialProviders: [{ id: 'zhipuai', name: '智谱 AI', environmentVariable: 'ZHIPU_API_KEY' }],
    resolve: async () => '', args: () => ['run'], parse: output => ({ content: output }),
  };
  const first = createAiCliService({ adapters: [adapter], credentialStore, platform: 'test' });
  await first.configureCredential('persistent-cli', { providerId: 'zhipuai', apiKey: 'persistent-secret' });
  const restarted = createAiCliService({ adapters: [adapter], credentialStore, platform: 'test' });
  const status = (await restarted.detectTools()).tools[0].credential;
  assert.equal(status.providers[0].state, 'configured');
  assert.equal(status.providers[0].source, 'Local Agent 本机加密存储');
  assert.equal(JSON.stringify(status).includes('persistent-secret'), false);
});

test('loads the merged project rule for every task and exposes it on the session', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'embedkit-ai-cli-constraints-'));
  await mkdir(join(directory, '.ai'));
  await writeFile(join(directory, '.ai', 'MERGED_CONSTRAINTS.md'), '# merged rules\n');
  let call = 0, received = '';
  const adapter = { id: 'test-cli', name: 'Test CLI', versionArgs: ['--version'], resolve: async () => 'test-cli', args: () => [], parse: output => ({ content: output }) };
  const processSpawner = () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => child.emit('close', 1);
    if (call++ === 0) queueMicrotask(() => { child.stdout.write('1.0'); child.emit('close', 0); });
    else { child.stdin.on('data', chunk => { received += chunk.toString(); }); child.stdin.on('finish', () => queueMicrotask(() => { child.stdout.write('ok'); child.emit('close', 0); })); }
    return child;
  };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: directory }), adapters: [adapter], processSpawner, platform: 'test' });
  try {
    await service.detectTools();
    const session = await service.createSession({ toolId: 'test-cli', directorySelectionId: 'selection-1' });
    assert.equal(session.constraintsPath, '.ai/MERGED_CONSTRAINTS.md');
    await service.sendMessage(session.id, 'inspect this project');
    assert.match(received, /必须先完整读取项目根目录下的 \.ai\/MERGED_CONSTRAINTS\.md/);
    assert.match(received, /继续读取 rules\/00_规范效力与加载规则\.md 和 RULES_INDEX\.md/);
    assert.match(received, /实现前先给出运行或设计模型、项目证据、资源影响、明确的未知项、方案和验证方法/);
    assert.match(received, /用户任务：\ninspect this project/);
    assert.match(received, /先判断任务需要的最小证据范围；只有需要证据时才读取文件或执行命令/);
    assert.match(received, /严格区分：已验证事实、用户提供信息、推断、建议和待办/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('rejects an unsafe merged rule target before creating a session', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'embedkit-ai-cli-unsafe-'));
  await mkdir(join(directory, '.ai', 'MERGED_CONSTRAINTS.md'), { recursive: true });
  const adapter = { id: 'test-cli', name: 'Test CLI', versionArgs: [], resolve: async () => 'test-cli', args: () => [], parse: output => ({ content: output }) };
  const processSpawner = () => { const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => {}; queueMicrotask(() => child.emit('close', 0)); return child; };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: directory }), adapters: [adapter], processSpawner, platform: 'test' });
  try {
    await service.detectTools();
    await assert.rejects(service.createSession({ toolId: 'test-cli', directorySelectionId: 'selection-1' }), /unsafe or exceeds/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('revalidates an expected merged rule before every task', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'embedkit-ai-cli-revalidate-'));
  await mkdir(join(directory, '.ai')); await writeFile(join(directory, '.ai', 'MERGED_CONSTRAINTS.md'), '# rules\n');
  const adapter = { id: 'test-cli', name: 'Test CLI', versionArgs: Array(), resolve: async () => 'test-cli', args: () => Array(), parse: output => ({ content: output }) };
  const processSpawner = () => { const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => {}; queueMicrotask(() => child.emit('close', 0)); return child; };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: directory }), adapters: [adapter], processSpawner, platform: 'test' });
  try {
    await service.detectTools();
    const session = await service.createSession({ toolId: 'test-cli', directorySelectionId: 'selection-1' });
    await unlink(join(directory, '.ai', 'MERGED_CONSTRAINTS.md'));
    await assert.rejects(service.sendMessage(session.id, 'inspect'), /disappeared after session creation/);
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

test('resolves, deduplicates and exposes bounded additional project bindings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-ai-cli-related-'));
  const primary = join(root, 'primary'), related = join(root, 'related');
  await mkdir(primary); await mkdir(related);
  const adapter = { id: 'test-cli', name: 'Test CLI', versionArgs: ['--version'], resolve: async () => 'test-cli', args: () => Array(), parse: output => ({ content: output }) };
  const processSpawner = () => { const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => child.emit('close', 1); queueMicrotask(() => child.emit('close', 0)); return child; };
  const bindings = new Map([['primary', primary], ['same-primary', primary], ['related', related]]);
  const service = createAiCliService({ getDirectorySelection: () => { throw new Error('selection not expected'); }, resolveProjectBinding: async id => ({ path: bindings.get(id) }), adapters: [adapter], processSpawner, platform: 'test' });
  try {
    await service.detectTools();
    const session = await service.createSession({ toolId: 'test-cli', projectBindingId: 'primary', additionalProjectBindingIds: ['same-primary', 'related'] });
    assert.equal(session.additionalDirectoryCount, 1);
    assert.deepEqual(service.getSession(session.id).additionalCwds, [await realpath(related)]);
    await assert.rejects(service.createSession({ toolId: 'test-cli', projectBindingId: 'primary', additionalProjectBindingIds: Array(MAX_AI_CLI_ADDITIONAL_DIRECTORIES + 1).fill(0).map((_, index) => `related-${index}`) }), /at most 4 entries/);
    await assert.rejects(service.createSession({ toolId: 'test-cli', projectBindingId: 'primary', additionalProjectBindingIds: ['related', 'related'] }), /unique non-empty strings/);
    await rm(related, { recursive: true, force: true });
    await assert.rejects(service.sendMessage(session.id, 'inspect both projects'), /additional authorized project directory is unavailable; reconnect/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('rejects additional project directories when the selected CLI cannot authorize them', async () => {
  const primary = await mkdtemp(join(tmpdir(), 'embedkit-nosupport-primary-'));
  const related = await mkdtemp(join(tmpdir(), 'embedkit-nosupport-related-'));
  const adapter = { id: 'no-support-cli', name: 'No Support CLI', versionArgs: Array(), resolve: async () => 'no-support-cli', args: () => Array(), parse: output => ({ content: output }), supportsAdditionalDirectories: false };
  const processSpawner = () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => child.emit('close', 1);
    queueMicrotask(() => { child.stdout.write('1.0.0'); child.emit('close', 0); });
    return child;
  };
  const service = createAiCliService({
    getDirectorySelection: () => ({ path: primary }),
    resolveProjectBinding: async id => ({ path: id === 'related' ? related : primary }),
    adapters: [adapter],
    processSpawner,
    platform: 'test',
  });
  try {
    await service.detectTools();
    await assert.rejects(
      service.createSession({ toolId: 'no-support-cli', directorySelectionId: 'selection-1', additionalProjectBindingIds: ['related'] }),
      error => error.code === 'AI_CLI_ADDITIONAL_DIRECTORIES_UNSUPPORTED' && error.statusCode === 400 && /one primary project directory/.test(error.message),
    );
  } finally {
    await rm(primary, { recursive: true, force: true });
    await rm(related, { recursive: true, force: true });
  }
});

test('evicts the oldest ready session when the retention limit is reached', async () => {
  const adapter = { id: 'test-cli', name: 'Test CLI', versionArgs: Array(), resolve: async () => 'test-cli', args: () => Array(), parse: output => ({ content: output }) };
  const processSpawner = () => { const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => child.emit('close', 1); queueMicrotask(() => child.emit('close', 0)); return child; };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: process.cwd() }), adapters: [adapter], processSpawner, platform: 'test' });
  await service.detectTools(); const retained = Array();
  for (let index = 0; index < 9; index += 1) retained.push(await service.createSession({ toolId: 'test-cli', directorySelectionId: `selection-${index}` }));
  assert.equal(service.getSession(retained[0].id), undefined);
  assert.ok(service.getSession(retained[8].id));
});

test('returns recoverable capacity when every retained session is running', async () => {
  const adapter = { id: 'test-cli', name: 'Test CLI', versionArgs: Array(), resolve: async () => 'test-cli', args: () => Array(), parse: output => ({ content: output }) };
  let probing = true;
  const processSpawner = () => { const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => child.emit('close', null, 'SIGTERM'); if (probing) { probing = false; queueMicrotask(() => child.emit('close', 0)); } return child; };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: process.cwd() }), adapters: [adapter], processSpawner, platform: 'test', idleTimeoutMs: 60_000 });
  await service.detectTools(); const sessions = Array(), pending = Array();
  for (let index = 0; index < 8; index += 1) { const session = await service.createSession({ toolId: 'test-cli', directorySelectionId: `selection-${index}` }); sessions.push(session); pending.push(service.sendMessage(session.id, 'keep running')); }
  await assert.rejects(() => service.createSession({ toolId: 'test-cli', directorySelectionId: 'selection-9' }), error => error.code === 'AI_CLI_CAPACITY' && error.statusCode === 429 && error.recoverable === true);
  for (const session of sessions) service.cancel(session.id);
  await Promise.allSettled(pending);
});

test('classifies invalid prompts before starting a process', async () => {
  const adapter = { id: 'test-cli', name: 'Test CLI', versionArgs: [], resolve: async () => 'test-cli', args: () => [], parse: () => ({ content: 'ok' }) };
  const processSpawner = () => { const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => {}; queueMicrotask(() => child.emit('close', 0)); return child; };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: process.cwd() }), adapters: [adapter], processSpawner, platform: 'test' });
  await service.detectTools(); const session = await service.createSession({ toolId: 'test-cli', directorySelectionId: 'selection-1' });
  await assert.rejects(() => service.sendMessage(session.id, '   '), error => error.code === 'AI_CLI_PROMPT_EMPTY' && error.statusCode === 400);
  await assert.rejects(() => service.sendMessage(session.id, 'invalid\0prompt'), error => error.code === 'AI_CLI_PROMPT_INVALID_CHARACTER' && error.statusCode === 400);
  await assert.rejects(() => service.sendMessage(session.id, 'valid', 59_999), /60000-3600000/);
  await assert.rejects(() => service.sendMessage(session.id, 'valid', 60_000, 'full-access'), /read-only, workspace-write, or elevated/);
});

test('classifies a session lost after Local Agent restart as recoverable', async () => {
  const adapter = { id: 'test-cli', name: 'Test CLI', versionArgs: Array(), resolve: async () => 'test-cli', args: () => Array(), parse: output => ({ content: output }) };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: process.cwd() }), adapters: [adapter], processSpawner: () => { throw new Error('must not spawn'); }, platform: 'test' });
  await assert.rejects(service.sendMessage('11111111-1111-4111-8111-111111111111', 'inspect'), error => error.code === 'AI_CLI_SESSION_MISSING' && error.statusCode === 404 && error.recoverable === true);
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

test('records a selected model and rejects unsafe model arguments', async () => {
  const adapter = { id: 'test-cli', name: 'Test CLI', versionArgs: [], resolve: async () => 'test-cli', args: () => [], parse: () => ({ content: 'ok' }) };
  const processSpawner = () => { const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => {}; queueMicrotask(() => child.emit('close', 0)); return child; };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: process.cwd() }), adapters: [adapter], processSpawner, platform: 'test' });
  await service.detectTools();
  const selected = await service.createSession({ toolId: 'test-cli', directorySelectionId: 'selection-1', model: 'model-family/v2' });
  assert.equal(selected.model, 'model-family/v2');
  await assert.rejects(service.createSession({ toolId: 'test-cli', directorySelectionId: 'selection-2', model: 'model; remove-files' }), /1-128 character model ID/);
});

test('stops a CLI response that exceeds the byte limit in one chunk', async () => {
  const adapter = { id: 'test-cli', name: 'Test CLI', versionArgs: [], resolve: async () => 'test-cli', args: () => [], parse: output => ({ content: output }) };
  let call = 0, killed = false;
  const processSpawner = () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => { killed = true; child.emit('close', 1); };
    queueMicrotask(() => { if (call++ === 0) child.emit('close', 0); else child.stdout.write(Buffer.alloc(1024 * 1024 + 1)); });
    return child;
  };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: process.cwd() }), adapters: [adapter], processSpawner, platform: 'test', idleTimeoutMs: 60_000 });
  await service.detectTools(); const session = await service.createSession({ toolId: 'test-cli', directorySelectionId: 'selection-1' });
  await assert.rejects(() => service.sendMessage(session.id, 'inspect'), /retained output exceeded 1048576 bytes/);
  assert.equal(killed, true);
});

test('streams large Codex command events without treating raw activity as retained output', async () => {
  const adapter = defaultAiCliAdapters.find(item => item.id === 'codex');
  let call = 0;
  const processSpawner = () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => child.emit('close', 1);
    queueMicrotask(() => {
      if (call++ === 0) { child.stdout.write('codex-cli 1.0'); child.emit('close', 0); return; }
      child.stdout.write(`${JSON.stringify({ type: 'thread.started', thread_id: 'thread-1' })}\n`);
      const noisyEvent = `${JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', aggregated_output: 'x'.repeat(700_000) } })}\n`;
      child.stdout.write(noisyEvent); child.stdout.write(noisyEvent);
      child.stdout.write(`${JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'analysis complete' } })}\n`);
      child.emit('close', 0);
    });
    return child;
  };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: process.cwd() }), adapters: [adapter], processSpawner, platform: 'test', idleTimeoutMs: 60_000 });
  await service.detectTools(); const session = await service.createSession({ toolId: 'codex', directorySelectionId: 'selection-1' });
  const result = await service.sendMessage(session.id, 'inspect');
  assert.equal(result.message.content, 'analysis complete');
  assert.deepEqual(result.session.lastMessage, { role: 'assistant', content: 'analysis complete' });
  assert.deepEqual(service.publicSession(service.getSession(session.id)).lastMessage, result.message);
  assert.equal(service.getSession(session.id).vendorSessionId, 'thread-1');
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
  let activeTimer;
  const scheduleTimeout = (callback, delay) => { activeTimer = { callback, delay, cancelled: false }; return activeTimer; };
  const cancelTimeout = timer => { if (timer) timer.cancelled = true; };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: process.cwd() }), adapters: [adapter], processSpawner, platform: 'test', idleTimeoutMs: 60_000, scheduleTimeout, cancelTimeout });
  await service.detectTools(); const session = await service.createSession({ toolId: 'test-cli', directorySelectionId: 'selection-1' });
  const pending = service.sendMessage(session.id, 'long task'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(activeTimer.delay, 60_000); activeTimer.callback();
  await assert.rejects(() => pending, error => error.code === 'AI_CLI_TIMEOUT' && error.statusCode === 504 && error.recoverable === true);
  assert.equal(killed, true); assert.equal(service.publicSession(service.getSession(session.id)).state, 'ready');
  const recovered = await service.sendMessage(session.id, 'narrow follow-up');
  assert.equal(recovered.message.content, 'recovered'); assert.equal(recovered.session.turnCount, 1);
});

test('restarts the adjustable idle deadline whenever stdout or stderr is active', async () => {
  const timers = [];
  const scheduleTimeout = (callback, delay) => { const timer = { callback, delay, cancelled: false }; timers.push(timer); return timer; };
  const cancelTimeout = timer => { if (timer) timer.cancelled = true; };
  let call = 0, messageChild;
  const adapter = { id: 'test-cli', name: 'Test CLI', versionArgs: [], resolve: async () => 'test-cli', args: () => [], parse: output => ({ content: output }) };
  const processSpawner = () => { const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => child.emit('close', 1); if (call++ === 0) queueMicrotask(() => child.emit('close', 0)); else messageChild = child; return child; };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: process.cwd() }), adapters: [adapter], processSpawner, platform: 'test', idleTimeoutMs: 60_000, scheduleTimeout, cancelTimeout });
  await service.detectTools(); const session = await service.createSession({ toolId: 'test-cli', directorySelectionId: 'selection-1' });
  const pending = service.sendMessage(session.id, 'active task', 120_000); await new Promise(resolve => setImmediate(resolve));
  const initial = timers.at(-1); assert.equal(initial.delay, 120_000);
  messageChild.stderr.write('progress'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(initial.cancelled, true); assert.equal(timers.at(-1).delay, 120_000);
  messageChild.stdout.write('done'); messageChild.emit('close', 0);
  assert.equal((await pending).message.content, 'done');
});

test('exposes bounded activity while a CLI answer is still running', async () => {
  let call = 0, messageChild;
  const adapter = { id: 'test-cli', name: 'Test CLI', versionArgs: [], resolve: async () => 'test-cli', args: () => [], parse: () => ({ content: 'done' }) };
  const processSpawner = () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => child.emit('close', 1);
    if (call++ === 0) queueMicrotask(() => child.emit('close', 0)); else messageChild = child;
    return child;
  };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: process.cwd() }), adapters: [adapter], processSpawner, platform: 'test', idleTimeoutMs: 60_000 });
  await service.detectTools(); const session = await service.createSession({ toolId: 'test-cli', directorySelectionId: 'selection-1' });
  const pending = service.sendMessage(session.id, 'inspect'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(service.publicSession(service.getSession(session.id)).activity.phase, 'AI CLI 已启动，等待首个输出');
  messageChild.stdout.write(`${JSON.stringify({ type: 'turn.started' })}\n${JSON.stringify({ type: 'item.started', item: { type: 'command_execution' } })}\n`);
  await new Promise(resolve => setImmediate(resolve));
  const running = service.publicSession(service.getSession(session.id));
  assert.equal(running.state, 'running'); assert.equal(running.activity.phase, 'AI 正在检查工程'); assert.ok(running.activity.outputBytes > 0); assert.ok(running.activity.lastOutputAt); assert.equal(running.activity.preview, '');
  messageChild.emit('close', 0); await pending;
  assert.equal(service.publicSession(service.getSession(session.id)).activity, undefined);
});

test('exposes a bounded assistant preview before a Codex process finishes', async () => {
  const adapter = defaultAiCliAdapters.find(item => item.id === 'codex');
  let call = 0, messageChild;
  const processSpawner = () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => child.emit('close', 1);
    if (call++ === 0) queueMicrotask(() => child.emit('close', 0)); else messageChild = child;
    return child;
  };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: process.cwd() }), adapters: [adapter], processSpawner, platform: 'test', idleTimeoutMs: 60_000 });
  await service.detectTools(); const session = await service.createSession({ toolId: 'codex', directorySelectionId: 'selection-1' });
  const pending = service.sendMessage(session.id, 'inspect'); await new Promise(resolve => setImmediate(resolve));
  messageChild.stdout.write(`${JSON.stringify({ type: 'thread.started', thread_id: 'thread-live' })}\n`);
  messageChild.stdout.write(`${JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '## 结论\n正在整理结果' } })}\n`);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(service.publicSession(service.getSession(session.id)).activity.preview, '## 结论\n正在整理结果');
  messageChild.emit('close', 0); assert.equal((await pending).message.content, '## 结论\n正在整理结果');
});

test('reports signal termination with structured CLI diagnostics instead of a null exit code', async () => {
  const adapter = { id: 'test-cli', name: 'Test CLI', versionArgs: Array(), resolve: async () => 'test-cli', args: () => Array(), parse: output => ({ content: output }) };
  let call = 0;
  const processSpawner = () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => child.emit('close', null, 'SIGTERM');
    const current = call++;
    queueMicrotask(() => {
      if (current === 0) child.emit('close', 0);
      else { child.stdout.write(`${JSON.stringify({ type: 'error', message: 'request timed out' })}\n`); child.emit('close', null, 'SIGTERM'); }
    });
    return child;
  };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: process.cwd() }), adapters: [adapter], processSpawner, platform: 'test', idleTimeoutMs: 60_000 });
  await service.detectTools(); const session = await service.createSession({ toolId: 'test-cli', directorySelectionId: 'selection-1' });
  await assert.rejects(() => service.sendMessage(session.id, 'inspect'), error => error.code === 'AI_CLI_TERMINATED' && error.statusCode === 502 && /SIGTERM.*request timed out/.test(error.message) && !error.message.includes('code null'));
});

test('classifies an explicit stop as cancellation and keeps the session reusable', async () => {
  const adapter = { id: 'test-cli', name: 'Test CLI', versionArgs: Array(), resolve: async () => 'test-cli', args: () => Array(), parse: output => ({ content: output }) };
  let call = 0, messageChild;
  const processSpawner = () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => child.emit('close', null, 'SIGTERM');
    if (call++ === 0) queueMicrotask(() => child.emit('close', 0)); else messageChild = child;
    return child;
  };
  const service = createAiCliService({ getDirectorySelection: () => ({ path: process.cwd() }), adapters: [adapter], processSpawner, platform: 'test', idleTimeoutMs: 60_000 });
  await service.detectTools(); const session = await service.createSession({ toolId: 'test-cli', directorySelectionId: 'selection-1' });
  const pending = service.sendMessage(session.id, 'inspect'); await new Promise(resolve => setImmediate(resolve));
  assert.ok(messageChild); assert.equal(service.cancel(session.id), true);
  await assert.rejects(() => pending, error => error.code === 'AI_CLI_CANCELLED' && error.statusCode === 409);
  assert.equal(service.publicSession(service.getSession(session.id)).state, 'ready');
});

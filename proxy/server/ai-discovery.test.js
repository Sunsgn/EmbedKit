import assert from 'node:assert/strict';
import test from 'node:test';
import { AI_DISCOVERY_ADAPTER_VERSION, createAiDiscovery } from './ai-discovery.js';

const probe = (id, detect, apiVersion = AI_DISCOVERY_ADAPTER_VERSION) => ({ id, version: '1.0.0', apiVersion, detect });

test('AI discovery isolates failed probes and deduplicates stable server URLs', async () => {
  const discovery = createAiDiscovery({
    getJson: async () => ({}),
    probes: [
      probe('failed', async () => { throw new Error('offline'); }),
      probe('first', async () => [{ name: 'First', url: 'http://localhost:1000', models: [] }]),
      probe('duplicate', async () => [{ name: 'Duplicate', url: 'http://localhost:1000', models: [] }]),
      probe('second', async () => [{ name: 'Second', url: 'http://localhost:2000', models: [] }]),
    ],
  });
  assert.deepEqual((await discovery.detectServers()).map(server => server.name), ['First', 'Second']);
});

test('AI discovery ignores incompatible and malformed adapters', async () => {
  const discovery = createAiDiscovery({ probes: [probe('future', async () => [], 2), { id: 'invalid' }] });
  assert.deepEqual(await discovery.detectServers(), []);
});

test('default probes preserve empty Ollama as an available server without inventing a model', async () => {
  const calls = [];
  const discovery = createAiDiscovery({
    getJson: async url => {
      calls.push(url);
      if (url.endsWith('/api/tags')) return { models: [] };
      throw new Error('not running');
    },
  });
  const servers = await discovery.detectServers();
  assert.equal(servers[0].name, 'Ollama');
  assert.deepEqual(servers[0].models, []);
  assert.ok(calls.some(url => url.includes('/v1/models')));
});

test('OpenCode discovery exposes provider-qualified models and server metadata', async () => {
  const discovery = createAiDiscovery({
    getJson: async url => {
      if (url.endsWith('/global/health')) return { healthy: true, version: '1.2.3' };
      if (url.endsWith('/provider')) return {
        all: {
          openai: { id: 'openai', models: { 'gpt-4o': { name: 'GPT-4o' } } },
          local: { id: 'local', models: { qwen: { displayName: 'Qwen' } } },
        },
      };
      throw new Error('not running');
    },
  });
  const server = (await discovery.detectServers()).find(item => item.name === 'OpenCode');
  assert.deepEqual(server, {
    name: 'OpenCode', kind: 'opencode', url: 'http://localhost:3123', chatUrl: 'http://localhost:3123/message',
    models: [
      { id: 'openai/gpt-4o', name: 'GPT-4o', provider: 'openai' },
      { id: 'local/qwen', name: 'Qwen', provider: 'local' },
    ],
    version: '1.2.3',
  });
});

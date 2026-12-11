import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { detectCompatibleAgent } from './local-test.mjs';

test('reuses only an available protocol-compatible Local Agent', async t => {
  let protocolVersion = 1;
  const server = createServer((req, res) => {
    assert.equal(req.headers['x-embedkit-protocol'], '1');
    res.writeHead(200, { 'Connection': 'close', 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ available: true, protocolVersion, version: 'test-agent' }));
  });
  server.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}/api/agent/status`;

  assert.equal((await detectCompatibleAgent({ url })).version, 'test-agent');
  protocolVersion = 2;
  assert.equal(await detectCompatibleAgent({ url }), null);
});

test('degrades to starting a bundled Agent when no Agent is reachable', async () => {
  assert.equal(await detectCompatibleAgent({ url: 'http://127.0.0.1:1/api/agent/status', timeoutMs: 100 }), null);
});

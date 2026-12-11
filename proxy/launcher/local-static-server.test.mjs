import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createStaticHandler, resolveStaticPath } from './local-static-server.mjs';

test('resolves only packaged frontend paths', () => {
  const root = join(tmpdir(), 'embedkit-static-root');
  assert.equal(resolveStaticPath(root, '/EmbedKit/'), join(root, 'index.html'));
  assert.equal(resolveStaticPath(root, '/other/index.html'), null);
  assert.equal(resolveStaticPath(root, '/EmbedKit/%2e%2e/secret.txt'), false);
  assert.equal(resolveStaticPath(root, '/EmbedKit/assets%5csecret.js'), false);
});

test('serves the packaged entry and rejects writes', async t => {
  const root = mkdtempSync(join(tmpdir(), 'embedkit-static-'));
  writeFileSync(join(root, 'index.html'), '<title>EmbedKit</title>');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const server = createServer(createStaticHandler({ rootDirectory: root }));
  server.listen(0, '127.0.0.1');
  await onceListening(server);
  t.after(() => server.close());
  const { port } = server.address();

  const response = await fetch(`http://127.0.0.1:${port}/EmbedKit/`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.match(await response.text(), /EmbedKit/);

  const rejected = await fetch(`http://127.0.0.1:${port}/EmbedKit/`, { method: 'POST' });
  assert.equal(rejected.status, 405);
});

function onceListening(server) {
  if (server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
}

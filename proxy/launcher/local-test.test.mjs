import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { detectCompatibleAgent, detectRunningEmbedKit, resolveLaunchLayout } from './local-test.mjs';

test('resolves repository source mode to the latest built frontend and Agent', () => {
  const sourceRoot = new URL('../..', import.meta.url).pathname.replace(/^\/(.:)/, '$1');
  const layout = resolveLaunchLayout({ sourceRoot });
  assert.equal(layout.mode, 'source');
  assert.match(layout.frontendRoot.replaceAll('\\', '/'), /\/frontend\/dist$/);
  assert.match(layout.agentEntry.replaceAll('\\', '/'), /\/proxy\/proxy\.js$/);
});

test('rejects an invalid repository source root', () => {
  assert.throws(() => resolveLaunchLayout({ sourceRoot: 'Z:/not-an-embedkit-checkout' }), /does not contain/);
});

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

test('detects an existing EmbedKit frontend before starting another instance', async t => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Connection': 'close', 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>EmbedKit · Local Test</title>');
  });
  server.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { port } = server.address();

  assert.deepEqual(await detectRunningEmbedKit({ url: `http://127.0.0.1:${port}/EmbedKit/` }), {
    url: `http://127.0.0.1:${port}/EmbedKit/`,
    status: 200,
  });
});

test('does not treat an unrelated HTML service as EmbedKit', async t => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Connection': 'close', 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>Other service</title>');
  });
  server.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { port } = server.address();

  assert.equal(await detectRunningEmbedKit({ url: `http://127.0.0.1:${port}/EmbedKit/` }), null);
});

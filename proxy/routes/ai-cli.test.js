import test from 'node:test';
import assert from 'node:assert/strict';
import { registerAiCliRoutes } from './ai-cli.js';

test('maps an AI CLI execution timeout to a recoverable gateway timeout', async () => {
  const routes = [];
  let received;
  registerAiCliRoutes({ register: route => routes.push(route) }, {
    jsonResponse: (_res, status, body) => { response = { status, body }; },
    readBody: async () => ({ prompt: 'continue', idleTimeoutMs: 720_000, accessMode: 'workspace-write' }),
    service: { sendMessage: async (...args) => { received = args; const error = new Error('execution limit reached'); error.code = 'AI_CLI_TIMEOUT'; error.statusCode = 504; error.recoverable = true; throw error; } },
  });
  let response;
  const route = routes.find(item => item.id === 'ai-cli.message');
  await route.handler({ req: {}, res: {}, match: ['', 'session-1'] });
  assert.deepEqual(received, ['session-1', 'continue', 720_000, 'workspace-write']);
  assert.deepEqual(response, { status: 504, body: { error: 'execution limit reached', code: 'AI_CLI_TIMEOUT', recoverable: true } });
});

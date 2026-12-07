import test from 'node:test';
import assert from 'node:assert/strict';
import { registerAiCliRoutes } from './ai-cli.js';

test('maps an AI CLI execution timeout to a recoverable gateway timeout', async () => {
  const routes = [];
  registerAiCliRoutes({ register: route => routes.push(route) }, {
    jsonResponse: (_res, status, body) => { response = { status, body }; },
    readBody: async () => ({ prompt: 'continue' }),
    service: { sendMessage: async () => { const error = new Error('execution limit reached'); error.code = 'AI_CLI_TIMEOUT'; error.statusCode = 504; error.recoverable = true; throw error; } },
  });
  let response;
  const route = routes.find(item => item.id === 'ai-cli.message');
  await route.handler({ req: {}, res: {}, match: ['', 'session-1'] });
  assert.deepEqual(response, { status: 504, body: { error: 'execution limit reached', code: 'AI_CLI_TIMEOUT', recoverable: true } });
});

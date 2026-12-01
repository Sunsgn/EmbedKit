import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveAgentDataRoot } from './agent-data-root.js';

test('resolves the documented per-user Agent data roots without using the launch directory', () => {
  assert.equal(resolveAgentDataRoot({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' }, home: 'C:\\Users\\dev' }), 'C:\\Users\\dev\\AppData\\Local\\EmbedKit');
  assert.equal(resolveAgentDataRoot({ platform: 'darwin', env: {}, home: '/Users/dev' }), '/Users/dev/Library/Application Support/EmbedKit');
  assert.equal(resolveAgentDataRoot({ platform: 'linux', env: {}, home: '/home/dev' }), '/home/dev/.local/share/embedkit');
  assert.equal(resolveAgentDataRoot({ platform: 'linux', env: { XDG_DATA_HOME: '/data/dev' }, home: '/home/dev' }), '/data/dev/embedkit');
});

test('accepts only an explicit absolute data-root override', () => {
  assert.equal(resolveAgentDataRoot({ platform: 'linux', env: { EMBEDKIT_AGENT_DATA_ROOT: '/srv/embedkit-user' }, home: '/home/dev' }), '/srv/embedkit-user');
  assert.throws(() => resolveAgentDataRoot({ platform: 'linux', env: { EMBEDKIT_AGENT_DATA_ROOT: 'relative' }, home: '/home/dev' }), /must be absolute/);
  assert.throws(() => resolveAgentDataRoot({ platform: 'win32', env: { LOCALAPPDATA: 'relative' }, home: 'C:\\Users\\dev' }), /must be absolute/);
});

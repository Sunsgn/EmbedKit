import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAiCliCredentialStore } from './ai-cli-credential-store.js';

test('encrypts AI CLI credentials locally and restores them after restart', async () => {
  const stateRoot = await mkdtemp(join(tmpdir(), 'embedkit-ai-cli-credentials-'));
  try {
    const first = createAiCliCredentialStore({ stateRoot });
    await first.save(new Map([['opencode:zhipuai', 'zhipu-secret-value']]));
    const raw = await readFile(first.stateFile, 'utf8');
    assert.equal(raw.includes('zhipu-secret-value'), false);
    assert.match(raw, /"algorithm":"aes-256-gcm"/);

    const restarted = createAiCliCredentialStore({ stateRoot });
    assert.equal((await restarted.load()).get('opencode:zhipuai'), 'zhipu-secret-value');
    await restarted.save(new Map());
    assert.equal((await createAiCliCredentialStore({ stateRoot }).load()).size, 0);
  } finally { await rm(stateRoot, { recursive: true, force: true }); }
});

test('fails closed when the encrypted credential state is damaged', async () => {
  const stateRoot = await mkdtemp(join(tmpdir(), 'embedkit-ai-cli-credentials-damaged-'));
  try {
    const store = createAiCliCredentialStore({ stateRoot });
    await store.save(new Map([['opencode:zhipuai', 'zhipu-secret-value']]));
    const raw = JSON.parse(await readFile(store.stateFile, 'utf8'));
    raw.ciphertext = `${raw.ciphertext.slice(0, -2)}AA`;
    await writeFile(store.stateFile, JSON.stringify(raw));
    await assert.rejects(() => createAiCliCredentialStore({ stateRoot }).load());
  } finally { await rm(stateRoot, { recursive: true, force: true }); }
});

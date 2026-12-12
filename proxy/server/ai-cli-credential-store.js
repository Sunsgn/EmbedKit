import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const SCHEMA_VERSION = 1;
const MAX_CREDENTIALS = 64;
const safeId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,79}$/i.test(value);

export function createAiCliCredentialStore({ stateRoot } = {}) {
  if (!stateRoot) throw new Error('AI CLI credential store requires a state root');
  const keyFile = join(stateRoot, 'credentials.key');
  const stateFile = join(stateRoot, 'credentials.v1.json');
  let keyPromise;

  const loadKey = () => {
    if (!keyPromise) keyPromise = (async () => {
      await mkdir(stateRoot, { recursive: true, mode: 0o700 });
      try {
        const existing = await readFile(keyFile);
        if (existing.length !== 32) throw new Error('AI CLI credential encryption key is invalid');
        return existing;
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
        const created = randomBytes(32);
        try { await writeFile(keyFile, created, { flag: 'wx', mode: 0o600 }); }
        catch (writeError) { if (writeError?.code !== 'EEXIST') throw writeError; return readFile(keyFile); }
        return created;
      }
    })();
    return keyPromise;
  };

  const decrypt = async payload => {
    if (payload?.schemaVersion !== SCHEMA_VERSION || payload.algorithm !== 'aes-256-gcm') throw new Error('AI CLI credential store format is unsupported');
    const key = await loadKey();
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(payload.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(payload.ciphertext, 'base64')), decipher.final()]).toString('utf8'));
  };

  const load = async () => {
    let payload;
    try { payload = JSON.parse(await readFile(stateFile, 'utf8')); }
    catch (error) { if (error?.code === 'ENOENT') return new Map(); throw new Error('AI CLI credential store is damaged'); }
    const decoded = await decrypt(payload);
    if (!Array.isArray(decoded) || decoded.length > MAX_CREDENTIALS) throw new Error('AI CLI credential store exceeds its supported limits');
    const entries = decoded.map(item => {
      if (!safeId(item?.toolId) || !safeId(item?.providerId) || typeof item.apiKey !== 'string' || !item.apiKey || item.apiKey.length > 4096) throw new Error('AI CLI credential store contains an invalid entry');
      return [`${item.toolId}:${item.providerId}`, item.apiKey];
    });
    return new Map(entries);
  };

  const save = async credentials => {
    const entries = [...credentials].map(([key, apiKey]) => {
      const separator = key.indexOf(':');
      return { toolId: key.slice(0, separator), providerId: key.slice(separator + 1), apiKey };
    });
    if (entries.length > MAX_CREDENTIALS || entries.some(item => !safeId(item.toolId) || !safeId(item.providerId))) throw new Error('AI CLI credential store exceeds its supported limits');
    const key = await loadKey(), iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(entries)), cipher.final()]);
    const payload = { schemaVersion: SCHEMA_VERSION, algorithm: 'aes-256-gcm', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') };
    await mkdir(dirname(stateFile), { recursive: true, mode: 0o700 });
    const temporary = `${stateFile}.${process.pid}.${randomUUID()}.tmp`;
    try { await writeFile(temporary, JSON.stringify(payload), { flag: 'wx', mode: 0o600 }); await rename(temporary, stateFile); }
    finally { await rm(temporary, { force: true }).catch(() => undefined); }
  };

  return { load, save, stateFile };
}

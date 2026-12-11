import { randomUUID } from 'crypto';
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'fs/promises';
import { basename, dirname } from 'path';

export const PROJECT_BINDING_SCHEMA_VERSION = 1;

const bindingError = (code, message) => Object.assign(new Error(message), { code });
const identityOf = info => `${String(info.dev)}:${String(info.ino)}`;
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

export function createProjectBindingService({ stateFile, legacyStateFiles = [], maxBindings = 128, now = Date.now, renameFile = rename, removeFile = rm, retryWait = wait } = {}) {
  if (!stateFile) throw new Error('Project binding service requires a state file');
  let loaded = false;
  let loadPromise = null;
  let saveQueue = Promise.resolve();
  let bindings = [];
  const parseBindings = text => {
    const parsed = JSON.parse(text);
    return parsed?.schemaVersion === PROJECT_BINDING_SCHEMA_VERSION && Array.isArray(parsed.bindings)
      ? parsed.bindings.filter(item => item && typeof item.bindingId === 'string' && typeof item.canonicalRoot === 'string' && typeof item.rootIdentity === 'string' && typeof item.createdAt === 'string').slice(0, maxBindings)
      : [];
  };
  const load = async () => {
    if (loaded) return;
    if (!loadPromise) loadPromise = (async () => {
      try {
        bindings = parseBindings(await readFile(stateFile, 'utf8'));
        loaded = true;
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          if (!(error instanceof SyntaxError)) throw error;
          loaded = true;
          return;
        }
        for (const legacyStateFile of [...new Set(legacyStateFiles)].filter(file => file && file !== stateFile)) {
          try {
            bindings = parseBindings(await readFile(legacyStateFile, 'utf8'));
            loaded = true;
            await save();
            return;
          } catch (legacyError) {
            if (legacyError?.code !== 'ENOENT' && !(legacyError instanceof SyntaxError)) throw legacyError;
          }
        }
        loaded = true;
      }
    })().finally(() => { loadPromise = null; });
    await loadPromise;
  };
  const save = () => {
    const serialized = JSON.stringify({ schemaVersion: PROJECT_BINDING_SCHEMA_VERSION, bindings }, null, 2);
    const persist = async () => {
      await mkdir(dirname(stateFile), { recursive: true });
      const temporary = `${stateFile}.${process.pid}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, serialized, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        for (let attempt = 0; ; attempt += 1) try { await renameFile(temporary, stateFile); break; }
        catch (error) { if (!RETRYABLE_RENAME_CODES.has(error?.code) || attempt >= 5) throw error; await retryWait(25 * (2 ** attempt)); }
      } finally { await removeFile(temporary, { force: true }).catch(() => undefined); }
    };
    const pending = saveQueue.then(persist, persist);
    saveQueue = pending.catch(() => undefined);
    return pending;
  };
  const publicBinding = binding => ({ schemaVersion: PROJECT_BINDING_SCHEMA_VERSION, bindingId: binding.bindingId, displayName: basename(binding.canonicalRoot), verifiedAt: binding.verifiedAt });
  const inspectRoot = async path => {
    let canonicalRoot;
    try { canonicalRoot = await realpath(path); }
    catch { throw bindingError('PROJECT_BINDING_UNAVAILABLE', '已授权的工程目录不存在或当前无法访问，请重新定位'); }
    const info = await stat(canonicalRoot);
    if (!info.isDirectory()) throw bindingError('PROJECT_BINDING_UNAVAILABLE', '已授权的工程路径不再是目录，请重新定位');
    return { canonicalRoot, rootIdentity: identityOf(info) };
  };
  const resolve = async bindingId => {
    await load();
    const binding = bindings.find(item => item.bindingId === bindingId);
    if (!binding) throw bindingError('PROJECT_BINDING_MISSING', '工程目录授权不存在或已撤销，请重新定位');
    const current = await inspectRoot(binding.canonicalRoot);
    if (current.canonicalRoot !== binding.canonicalRoot || current.rootIdentity !== binding.rootIdentity) throw bindingError('PROJECT_BINDING_CHANGED', '工程目录已移动或被替换，请重新定位后再扫描');
    binding.verifiedAt = new Date(now()).toISOString();
    await save();
    return { path: binding.canonicalRoot, binding: publicBinding(binding) };
  };
  return {
    async create(path) {
      await load();
      const root = await inspectRoot(path), timestamp = new Date(now()).toISOString();
      bindings = bindings.filter(item => item.canonicalRoot !== root.canonicalRoot);
      const binding = { bindingId: randomUUID(), ...root, createdAt: timestamp, verifiedAt: timestamp };
      bindings = [binding, ...bindings].slice(0, maxBindings);
      await save();
      return publicBinding(binding);
    },
    resolve,
    async get(bindingId) { return (await resolve(bindingId)).binding; },
    async revoke(bindingId) {
      await load();
      const before = bindings.length;
      bindings = bindings.filter(item => item.bindingId !== bindingId);
      if (bindings.length !== before) await save();
      return bindings.length !== before;
    },
  };
}

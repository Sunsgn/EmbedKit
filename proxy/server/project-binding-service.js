import { randomUUID } from 'crypto';
import { mkdir, readFile, realpath, rename, stat, writeFile } from 'fs/promises';
import { basename, dirname } from 'path';

export const PROJECT_BINDING_SCHEMA_VERSION = 1;

const bindingError = (code, message) => Object.assign(new Error(message), { code });
const identityOf = info => `${String(info.dev)}:${String(info.ino)}`;

export function createProjectBindingService({ stateFile, maxBindings = 128, now = Date.now } = {}) {
  if (!stateFile) throw new Error('Project binding service requires a state file');
  let loaded = false;
  let bindings = [];
  const load = async () => {
    if (loaded) return;
    loaded = true;
    try {
      const parsed = JSON.parse(await readFile(stateFile, 'utf8'));
      if (parsed?.schemaVersion !== PROJECT_BINDING_SCHEMA_VERSION || !Array.isArray(parsed.bindings)) return;
      bindings = parsed.bindings.filter(item => item && typeof item.bindingId === 'string' && typeof item.canonicalRoot === 'string' && typeof item.rootIdentity === 'string' && typeof item.createdAt === 'string').slice(0, maxBindings);
    } catch (error) {
      if (error?.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
  };
  const save = async () => {
    await mkdir(dirname(stateFile), { recursive: true });
    const temporary = `${stateFile}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify({ schemaVersion: PROJECT_BINDING_SCHEMA_VERSION, bindings }, null, 2), { encoding: 'utf8', mode: 0o600 });
    await rename(temporary, stateFile);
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

import { lstat, open, opendir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const MAX_FILES_PER_DAY = 4096;
const MAX_TAIL_BYTES = 1024 * 1024;
const MAX_MODEL_CACHE_BYTES = 2 * 1024 * 1024;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const CODEX_THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const codexDirectory = () => process.env.CODEX_HOME || join(homedir(), '.codex');

export async function readCodexCachedModels(path = join(codexDirectory(), 'models_cache.json')) {
  try {
    if (!(await lstat(path)).isFile()) return [];
    const handle = await open(path, 'r');
    try {
      const { size } = await handle.stat();
      if (size > MAX_MODEL_CACHE_BYTES) return [];
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await handle.read(buffer, 0, size, 0);
      const cache = JSON.parse(buffer.toString('utf8', 0, bytesRead));
      if (!Array.isArray(cache.models)) return [];
      return [...new Set(cache.models.slice(0, 256).filter(model => model?.visibility === 'list').map(model => model?.slug).filter(slug => typeof slug === 'string' && MODEL_ID.test(slug)))];
    } finally { await handle.close(); }
  } catch { return []; }
}

export async function readCodexConfiguredProvider(path = join(codexDirectory(), 'config.toml')) {
  try {
    if (!(await lstat(path)).isFile()) return '';
    const handle = await open(path, 'r');
    try {
      const { size } = await handle.stat();
      if (size > 64 * 1024) return '';
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await handle.read(buffer, 0, size, 0);
      const top = buffer.toString('utf8', 0, bytesRead).split(/^\s*\[/m, 1)[0];
      if (/^\s*profile\s*=/m.test(top) || /"""|'''/.test(top)) return '';
      return /^\s*model_provider\s*=\s*(?:"([A-Za-z0-9._-]+)"|'([A-Za-z0-9._-]+)')[ \t]*(?:#.*)?$/m.exec(top)?.slice(1).find(Boolean) || '';
    } finally { await handle.close(); }
  } catch { return ''; }
}

export async function readCodexConfiguredModel(path = join(codexDirectory(), 'config.toml')) {
  try {
    if (!(await lstat(path)).isFile()) return '';
    const handle = await open(path, 'r');
    try {
      const { size } = await handle.stat();
      if (size > 64 * 1024) return '';
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await handle.read(buffer, 0, size, 0);
      const top = buffer.toString('utf8', 0, bytesRead).split(/^\s*\[/m, 1)[0];
      if (/^\s*profile\s*=/m.test(top) || /"""|'''/.test(top)) return '';
      return /^\s*model\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)')[ \t]*(?:#.*)?$/m.exec(top)?.slice(1).find(Boolean) || '';
    } finally { await handle.close(); }
  } catch { return ''; }
}

export async function readCodexTurnModel(threadId, { createdAt, startedAt, sessionsDirectory = join(codexDirectory(), 'sessions') }) {
  if (!CODEX_THREAD_ID.test(threadId)) return '';
  const started = Date.parse(startedAt);
  if (!Number.isFinite(started)) return '';
  const datedThread = threadId[14] === '7' ? parseInt(threadId.slice(0, 13).replace('-', ''), 16) : Date.parse(createdAt);
  if (!Number.isFinite(datedThread)) return '';
  const days = new Set();
  for (const offset of [0, -1, 1]) {
    const day = new Date(datedThread + offset * 86_400_000).toISOString().slice(0, 10);
    days.add(join(sessionsDirectory, ...day.split('-')));
  }
  for (const day of days) {
    try {
      let checked = 0;
      for await (const entry of await opendir(day)) {
        if (++checked > MAX_FILES_PER_DAY) break;
        if (!entry.isFile() || !entry.name.startsWith('rollout-') || !entry.name.toLowerCase().endsWith(`-${threadId.toLowerCase()}.jsonl`)) continue;
        const path = join(day, entry.name);
        if (!(await lstat(path)).isFile()) continue;
        const file = await open(path, 'r');
        try {
          const { size } = await file.stat();
          const buffer = Buffer.alloc(Math.min(size, MAX_TAIL_BYTES));
          const { bytesRead } = await file.read(buffer, 0, buffer.length, size - buffer.length);
          const lines = buffer.toString('utf8', 0, bytesRead).split('\n');
          for (let index = lines.length - 1; index >= (size > buffer.length ? 1 : 0); index--) {
            if (!lines[index].includes('"turn_context"')) continue;
            try {
              const record = JSON.parse(lines[index]);
              if (record.type === 'turn_context' && Date.parse(record.timestamp) >= started && typeof record.payload?.model === 'string') return record.payload.model;
            } catch { /* skip incomplete records */ }
          }
        } finally { await file.close(); }
      }
    } catch { /* model evidence may be unavailable for a CLI installation */ }
  }
  return '';
}

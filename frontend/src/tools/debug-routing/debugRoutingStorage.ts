import { parseDebugResult, parseDebugTask, type DebugResult, type DebugTask } from './debugRouting';

export const DEBUG_ROUTING_STORAGE_KEY = 'embedkit.debug-routing.history.v1';
export const DEBUG_ROUTING_HISTORY_LIMIT = 50;
const MAX_BYTES = 2 * 1024 * 1024;
const SCHEMA = 'embedkit.debug-routing.history';

interface Envelope { schema: typeof SCHEMA; version: 1; entries: Array<DebugRoutingHistoryEntry> }
export interface DebugRoutingHistoryEntry { task: DebugTask; result?: DebugResult; updatedAt: string }

const bytes = (value: string) => new TextEncoder().encode(value).byteLength;

function read(storage: Storage): Envelope {
  try {
    const value = JSON.parse(storage.getItem(DEBUG_ROUTING_STORAGE_KEY) || 'null') as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { schema: SCHEMA, version: 1, entries: Array<DebugRoutingHistoryEntry>() };
    const record = value as Record<string, unknown>;
    const rawEntries = record.schema === SCHEMA && record.version === 1 && Array.isArray(record.entries) ? record.entries : Array.isArray(value) ? value : Array<unknown>();
    const entries = Array<DebugRoutingHistoryEntry>();
    for (const item of rawEntries.slice(0, DEBUG_ROUTING_HISTORY_LIMIT)) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      try {
        const candidate = item as Record<string, unknown>;
        const task = parseDebugTask(JSON.stringify(candidate.task));
        const result = candidate.result === undefined ? undefined : parseDebugResult(JSON.stringify(candidate.result), task);
        entries.push({ task, result, updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : task.createdAt });
      } catch { /* isolate damaged records */ }
    }
    return { schema: SCHEMA, version: 1, entries };
  } catch { return { schema: SCHEMA, version: 1, entries: Array<DebugRoutingHistoryEntry>() }; }
}

function write(envelope: Envelope, storage: Storage) {
  const serialized = JSON.stringify(envelope);
  if (bytes(serialized) > MAX_BYTES) throw new Error('调试路由历史超过 2 MiB 上限，请导出并删除旧记录');
  try { storage.setItem(DEBUG_ROUTING_STORAGE_KEY, serialized); }
  catch (reason) { throw new Error(`调试路由历史保存失败：${reason instanceof Error ? reason.message : String(reason)}`); }
}

export function listDebugRoutingHistory(storage: Storage = localStorage) { return read(storage).entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)); }

export function saveDebugTaskHistory(task: DebugTask, storage: Storage = localStorage) {
  const envelope = read(storage), existing = envelope.entries.find(item => item.task.taskId === task.taskId);
  const entry = { task, result: existing?.result, updatedAt: new Date().toISOString() };
  write({ ...envelope, entries: [entry, ...envelope.entries.filter(item => item.task.taskId !== task.taskId)].slice(0, DEBUG_ROUTING_HISTORY_LIMIT) }, storage);
  return entry;
}

export function saveDebugResultHistory(result: DebugResult, storage: Storage = localStorage) {
  const envelope = read(storage), existing = envelope.entries.find(item => item.task.taskId === result.taskId);
  if (!existing) throw new Error('找不到结果对应的调试任务，请先导入任务 JSON');
  const entry = { ...existing, result, updatedAt: new Date().toISOString() };
  write({ ...envelope, entries: [entry, ...envelope.entries.filter(item => item.task.taskId !== result.taskId)].slice(0, DEBUG_ROUTING_HISTORY_LIMIT) }, storage);
  return entry;
}

export function deleteDebugRoutingHistory(taskId: string, storage: Storage = localStorage) {
  const envelope = read(storage);
  write({ ...envelope, entries: envelope.entries.filter(item => item.task.taskId !== taskId) }, storage);
}

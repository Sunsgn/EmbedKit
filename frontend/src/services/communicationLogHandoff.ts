export const COMMUNICATION_LOG_HANDOFF_SCHEMA = 'embedkit.communication-log-handoff';
export const COMMUNICATION_LOG_HANDOFF_VERSION = 1 as const;
export const COMMUNICATION_LOG_HANDOFF_KEY = 'embedkit.communication-log-handoff.pending';
export const COMMUNICATION_LOG_HANDOFF_MAX_BYTES = 1024 * 1024;
export const COMMUNICATION_LOG_HANDOFF_MAX_RECORDS = 10_000;
export const COMMUNICATION_LOG_HANDOFF_TTL_MS = 10 * 60 * 1000;

export type HandoffDirection = 'rx' | 'tx' | 'unknown';
export interface CommunicationLogHandoffRecord { sourceLine: number; direction: HandoffDirection; hex: string; byteLength: number }
export interface CommunicationLogHandoff { schema: typeof COMMUNICATION_LOG_HANDOFF_SCHEMA; version: 1; id: string; sourceId: string; sourceName: string; createdAt: string; expiresAt: string; byteLength: number; truncated: boolean; skippedRecords: number; records: CommunicationLogHandoffRecord[] }
export interface CommunicationLogHandoffInputRecord { sourceLine: number; direction: HandoffDirection; hex?: string; status?: 'valid' | 'warning' | 'invalid' }

const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const clean = (value: string, max: number) => Array.from(value).filter(character => character.charCodeAt(0) >= 0x20).join('').trim().slice(0, max);
function bytes(value: string) { const compact = value.replace(/(?:0x|[\s,;:_-])/gi, ''); return compact && compact.length % 2 === 0 && /^[0-9a-f]+$/i.test(compact) ? compact.match(/../g)!.map(item => Number.parseInt(item, 16)) : null; }
const hex = (value: number[]) => value.map(byte => byte.toString(16).padStart(2, '0').toUpperCase()).join(' ');

export function createCommunicationLogHandoff(input: { sourceId: string; sourceName: string; records: CommunicationLogHandoffInputRecord[]; now?: number }): CommunicationLogHandoff {
  const records: CommunicationLogHandoffRecord[] = []; let byteLength = 0, skippedRecords = 0, truncated = false;
  for (const record of input.records) {
    if (records.length >= COMMUNICATION_LOG_HANDOFF_MAX_RECORDS) { truncated = true; break; }
    const parsed = record.status === 'invalid' ? null : bytes(record.hex ?? '');
    if (!parsed) { skippedRecords += 1; continue; }
    if (byteLength + parsed.length > COMMUNICATION_LOG_HANDOFF_MAX_BYTES) { truncated = true; break; }
    records.push({ sourceLine: record.sourceLine, direction: record.direction, hex: hex(parsed), byteLength: parsed.length }); byteLength += parsed.length;
  }
  if (!records.length) throw new Error('选中记录没有可交接的有效 HEX 数据');
  const now = input.now ?? Date.now();
  return { schema: COMMUNICATION_LOG_HANDOFF_SCHEMA, version: 1, id: globalThis.crypto?.randomUUID?.() ?? `log-handoff-${now}`, sourceId: clean(input.sourceId, 300), sourceName: clean(input.sourceName, 300), createdAt: new Date(now).toISOString(), expiresAt: new Date(now + COMMUNICATION_LOG_HANDOFF_TTL_MS).toISOString(), byteLength, truncated, skippedRecords, records };
}

export function normalizeCommunicationLogHandoff(value: unknown, now = Date.now()): CommunicationLogHandoff | null {
  if (!object(value) || value.schema !== COMMUNICATION_LOG_HANDOFF_SCHEMA || value.version !== 1 || typeof value.id !== 'string' || typeof value.sourceId !== 'string' || typeof value.sourceName !== 'string' || typeof value.createdAt !== 'string' || typeof value.expiresAt !== 'string' || Date.parse(value.expiresAt) <= now || !Array.isArray(value.records)) return null;
  const records: CommunicationLogHandoffRecord[] = []; let byteLength = 0;
  for (const item of value.records) {
    if (!object(item) || !Number.isSafeInteger(item.sourceLine) || Number(item.sourceLine) < 1 || !['rx', 'tx', 'unknown'].includes(String(item.direction)) || typeof item.hex !== 'string') return null;
    const parsed = bytes(item.hex); if (!parsed || byteLength + parsed.length > COMMUNICATION_LOG_HANDOFF_MAX_BYTES || records.length >= COMMUNICATION_LOG_HANDOFF_MAX_RECORDS) return null;
    records.push({ sourceLine: Number(item.sourceLine), direction: item.direction as HandoffDirection, hex: hex(parsed), byteLength: parsed.length }); byteLength += parsed.length;
  }
  if (!records.length || value.byteLength !== byteLength) return null;
  return { schema: COMMUNICATION_LOG_HANDOFF_SCHEMA, version: 1, id: clean(value.id, 300), sourceId: clean(value.sourceId, 300), sourceName: clean(value.sourceName, 300), createdAt: value.createdAt, expiresAt: value.expiresAt, byteLength, truncated: value.truncated === true, skippedRecords: Number.isSafeInteger(value.skippedRecords) && Number(value.skippedRecords) >= 0 ? Number(value.skippedRecords) : 0, records };
}

export function writeCommunicationLogHandoff(value: CommunicationLogHandoff, storage: Storage = sessionStorage) { storage.setItem(COMMUNICATION_LOG_HANDOFF_KEY, JSON.stringify(value)); }
export function readCommunicationLogHandoff(storage: Storage = sessionStorage, now = Date.now()) { const raw = storage.getItem(COMMUNICATION_LOG_HANDOFF_KEY); if (!raw) return null; try { const value = normalizeCommunicationLogHandoff(JSON.parse(raw), now); if (!value) storage.removeItem(COMMUNICATION_LOG_HANDOFF_KEY); return value; } catch { storage.removeItem(COMMUNICATION_LOG_HANDOFF_KEY); return null; } }
export function clearCommunicationLogHandoff(id?: string, storage: Storage = sessionStorage) { if (!id) { storage.removeItem(COMMUNICATION_LOG_HANDOFF_KEY); return; } const value = readCommunicationLogHandoff(storage); if (!value || value.id === id) storage.removeItem(COMMUNICATION_LOG_HANDOFF_KEY); }
export const communicationLogHandoffHex = (value: CommunicationLogHandoff) => value.records.map(record => record.hex).join('\n');

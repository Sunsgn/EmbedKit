import { sendBoundSessionData, type BoundSessionSendRequest, type BoundSessionSendResult } from './boundSessionSender';

export const COMMUNICATION_REPLAY_SCHEMA = 'embedkit.communication-replay-plan';
export const COMMUNICATION_REPLAY_VERSION = 1 as const;
export const COMMUNICATION_REPLAY_MAX_RECORDS = 100;
export const COMMUNICATION_REPLAY_MAX_BYTES = 64 * 1024;
export const COMMUNICATION_REPLAY_MIN_INTERVAL_MS = 20;
export const COMMUNICATION_REPLAY_MAX_INTERVAL_MS = 5000;
export const COMMUNICATION_REPLAY_MAX_REPEATS = 3;

export interface ReplayInputRecord { sourceLine: number; direction: 'rx' | 'tx' | 'unknown'; hex?: string; status?: 'valid' | 'warning' | 'invalid' }
export interface CommunicationReplayRecord { sourceLine: number; hex: string; byteLength: number }
export interface CommunicationReplayPlan { schema: typeof COMMUNICATION_REPLAY_SCHEMA; version: 1; id: string; sourceId: string; sourceName: string; createdAt: string; intervalMs: number; repeats: number; byteLength: number; records: CommunicationReplayRecord[] }
export interface CommunicationReplayStep { repeat: number; index: number; sourceLine: number; hex: string; byteLength: number; status: 'sent' | 'failed'; sent?: number; error?: string; finishedAt: string }
export interface CommunicationReplayResult { planId: string; status: 'completed' | 'stopped' | 'failed'; startedAt: string; finishedAt: string; sentRecords: number; sentBytes: number; steps: CommunicationReplayStep[]; error?: string }

function parseHex(value: string) { const compact = value.replace(/(?:0x|[\s,;:_-])/gi, ''); return compact && compact.length % 2 === 0 && /^[0-9a-f]+$/i.test(compact) ? compact.match(/../g)!.map(item => Number.parseInt(item, 16)) : null; }
const formatHex = (bytes: number[]) => bytes.map(byte => byte.toString(16).padStart(2, '0').toUpperCase()).join(' ');
const clean = (value: string, max: number) => Array.from(value).filter(character => character.charCodeAt(0) >= 0x20).join('').trim().slice(0, max);

export function createCommunicationReplayPlan(input: { sourceId: string; sourceName: string; records: ReplayInputRecord[]; intervalMs?: number; repeats?: number }): CommunicationReplayPlan {
  if (!input.records.length) throw new Error('请先选择要重放的 TX HEX 记录');
  if (input.records.length > COMMUNICATION_REPLAY_MAX_RECORDS) throw new Error(`单次计划最多 ${COMMUNICATION_REPLAY_MAX_RECORDS} 条记录`);
  const records: CommunicationReplayRecord[] = []; let byteLength = 0;
  for (const record of input.records) {
    if (record.direction !== 'tx') throw new Error(`来源行 ${record.sourceLine} 不是 TX，不能加入安全重放计划`);
    if (record.status === 'invalid') throw new Error(`来源行 ${record.sourceLine} 无效，不能重放`);
    const bytes = parseHex(record.hex ?? ''); if (!bytes) throw new Error(`来源行 ${record.sourceLine} 没有有效 HEX 数据`);
    byteLength += bytes.length; if (byteLength > COMMUNICATION_REPLAY_MAX_BYTES) throw new Error('重放计划超过 64 KiB 上限');
    records.push({ sourceLine: record.sourceLine, hex: formatHex(bytes), byteLength: bytes.length });
  }
  const intervalMs = Math.floor(input.intervalMs ?? 100), repeats = Math.floor(input.repeats ?? 1);
  if (intervalMs < COMMUNICATION_REPLAY_MIN_INTERVAL_MS || intervalMs > COMMUNICATION_REPLAY_MAX_INTERVAL_MS) throw new Error(`发送间隔必须为 ${COMMUNICATION_REPLAY_MIN_INTERVAL_MS}–${COMMUNICATION_REPLAY_MAX_INTERVAL_MS} ms`);
  if (repeats < 1 || repeats > COMMUNICATION_REPLAY_MAX_REPEATS) throw new Error(`重复次数必须为 1–${COMMUNICATION_REPLAY_MAX_REPEATS}`);
  return { schema: COMMUNICATION_REPLAY_SCHEMA, version: 1, id: globalThis.crypto?.randomUUID?.() ?? `replay-${Date.now()}`, sourceId: clean(input.sourceId, 300), sourceName: clean(input.sourceName, 300), createdAt: new Date().toISOString(), intervalMs, repeats, byteLength, records };
}

const wait = (milliseconds: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) { reject(new DOMException('重放已停止', 'AbortError')); return; }
  const timer = globalThis.setTimeout(done, milliseconds);
  function done() { signal?.removeEventListener('abort', abort); resolve(); }
  function abort() { globalThis.clearTimeout(timer); reject(new DOMException('重放已停止', 'AbortError')); }
  signal?.addEventListener('abort', abort, { once: true });
});

export async function executeCommunicationReplay(plan: CommunicationReplayPlan, target: Omit<BoundSessionSendRequest, 'data' | 'encoding'>, options: { confirmed: boolean; signal?: AbortSignal; send?: typeof sendBoundSessionData; now?: () => number; onProgress?: (step: CommunicationReplayStep) => void } ): Promise<CommunicationReplayResult> {
  if (!options.confirmed) throw new Error('必须明确确认目标会话和重放风险');
  const send = options.send ?? sendBoundSessionData, now = options.now ?? Date.now, startedAt = new Date(now()).toISOString(), steps: CommunicationReplayStep[] = [];
  let sentBytes = 0;
  for (let repeat = 1; repeat <= plan.repeats; repeat += 1) for (let index = 0; index < plan.records.length; index += 1) {
    const record = plan.records[index];
    if (options.signal?.aborted) return { planId: plan.id, status: 'stopped', startedAt, finishedAt: new Date(now()).toISOString(), sentRecords: steps.filter(step => step.status === 'sent').length, sentBytes, steps };
    try {
      const response: BoundSessionSendResult = await send({ ...target, data: record.hex, encoding: 'hex' }, { signal: options.signal });
      if (response.sent !== record.byteLength) throw new Error(`来源行 ${record.sourceLine} 仅发送 ${response.sent}/${record.byteLength} B`);
      const step: CommunicationReplayStep = { repeat, index: index + 1, sourceLine: record.sourceLine, hex: record.hex, byteLength: record.byteLength, status: 'sent', sent: response.sent, finishedAt: new Date(now()).toISOString() }; steps.push(step); sentBytes += response.sent; options.onProgress?.(step);
    } catch (reason) {
      if (reason instanceof DOMException && reason.name === 'AbortError') return { planId: plan.id, status: 'stopped', startedAt, finishedAt: new Date(now()).toISOString(), sentRecords: steps.filter(step => step.status === 'sent').length, sentBytes, steps };
      const error = reason instanceof Error ? reason.message : String(reason), step: CommunicationReplayStep = { repeat, index: index + 1, sourceLine: record.sourceLine, hex: record.hex, byteLength: record.byteLength, status: 'failed', error, finishedAt: new Date(now()).toISOString() }; steps.push(step); options.onProgress?.(step);
      return { planId: plan.id, status: 'failed', startedAt, finishedAt: new Date(now()).toISOString(), sentRecords: steps.filter(item => item.status === 'sent').length, sentBytes, steps, error };
    }
    const last = repeat === plan.repeats && index === plan.records.length - 1;
    if (!last) try { await wait(plan.intervalMs, options.signal); } catch { return { planId: plan.id, status: 'stopped', startedAt, finishedAt: new Date(now()).toISOString(), sentRecords: steps.length, sentBytes, steps }; }
  }
  return { planId: plan.id, status: 'completed', startedAt, finishedAt: new Date(now()).toISOString(), sentRecords: steps.length, sentBytes, steps };
}

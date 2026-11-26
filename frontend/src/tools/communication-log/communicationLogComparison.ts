import type { CommunicationLogParseResult, CommunicationLogRecord } from './communicationLog';

export const COMMUNICATION_LOG_MAX_COMPARISON_EVIDENCE = 200;
export interface CommunicationLogSignatureDelta { signature: string; direction: CommunicationLogRecord['direction']; data: string; count: number; sourceLines: number[] }
export interface CommunicationLogPositionDelta { index: number; baselineLine?: number; currentLine?: number; baseline?: string; current?: string }
export interface CommunicationLogComparison {
  baselineSourceId: string;
  currentSourceId: string;
  confidence: 'high' | 'medium';
  notes: string[];
  summary: { records: number; bytes: number; rx: number; tx: number; unknown: number; invalid: number };
  added: CommunicationLogSignatureDelta[];
  removed: CommunicationLogSignatureDelta[];
  differingPositions: number;
  positionEvidence: CommunicationLogPositionDelta[];
  evidenceTruncated: boolean;
}

const normalizedData = (record: CommunicationLogRecord) => record.hex ? record.hex.replaceAll(' ', '').toUpperCase() : record.text ?? '';
const signature = (record: CommunicationLogRecord) => `${record.direction}|${record.hex ? 'hex' : 'text'}|${normalizedData(record)}`;
const display = (record: CommunicationLogRecord) => `${record.direction.toUpperCase()} ${record.hex ?? record.text ?? ''}`.trim();

function counts(records: CommunicationLogRecord[]) {
  const values = new Map<string, { record: CommunicationLogRecord; count: number; lines: number[] }>();
  for (const record of records) {
    const key = signature(record), existing = values.get(key);
    if (existing) { existing.count += 1; if (existing.lines.length < 5) existing.lines.push(record.sourceLine); }
    else values.set(key, { record, count: 1, lines: [record.sourceLine] });
  }
  return values;
}

function deltas(primary: Map<string, { record: CommunicationLogRecord; count: number; lines: number[] }>, secondary: Map<string, { record: CommunicationLogRecord; count: number; lines: number[] }>) {
  const result: CommunicationLogSignatureDelta[] = [];
  for (const [key, value] of primary) {
    const count = value.count - (secondary.get(key)?.count ?? 0);
    if (count > 0) result.push({ signature: key, direction: value.record.direction, data: value.record.hex ?? value.record.text ?? '', count, sourceLines: value.lines });
  }
  return result.sort((a, b) => b.count - a.count || a.signature.localeCompare(b.signature));
}

export function compareCommunicationLogs(current: CommunicationLogParseResult, baseline: CommunicationLogParseResult): CommunicationLogComparison {
  const currentCounts = counts(current.records), baselineCounts = counts(baseline.records), positionEvidence: CommunicationLogPositionDelta[] = [];
  const max = Math.max(current.records.length, baseline.records.length); let differingPositions = 0;
  for (let index = 0; index < max; index += 1) {
    const before = baseline.records[index], after = current.records[index];
    if (before && after && signature(before) === signature(after)) continue;
    differingPositions += 1;
    if (positionEvidence.length < COMMUNICATION_LOG_MAX_COMPARISON_EVIDENCE) positionEvidence.push({ index: index + 1, ...(before ? { baselineLine: before.sourceLine, baseline: display(before) } : {}), ...(after ? { currentLine: after.sourceLine, current: display(after) } : {}) });
  }
  const adapterMatch = current.adapterId === baseline.adapterId;
  return {
    baselineSourceId: baseline.source.id, currentSourceId: current.source.id,
    confidence: adapterMatch ? 'high' : 'medium',
    notes: ['时间戳不参与内容签名，避免采集时间差造成假变化', '位置差异按记录顺序比较，不推断丢包原因', ...(adapterMatch ? [] : ['两份日志使用不同适配器，差异可能包含格式归一化影响'])],
    summary: { records: current.records.length - baseline.records.length, bytes: current.summary.extractedBytes - baseline.summary.extractedBytes, rx: current.summary.rxRecords - baseline.summary.rxRecords, tx: current.summary.txRecords - baseline.summary.txRecords, unknown: current.summary.unknownDirectionRecords - baseline.summary.unknownDirectionRecords, invalid: current.summary.invalidRecords - baseline.summary.invalidRecords },
    added: deltas(currentCounts, baselineCounts), removed: deltas(baselineCounts, currentCounts), differingPositions, positionEvidence, evidenceTruncated: differingPositions > positionEvidence.length,
  };
}

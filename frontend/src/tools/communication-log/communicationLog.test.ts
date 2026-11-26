import { describe, expect, it } from 'vitest';
import { createCommunicationCapture } from '../../services/communicationCapture';
import { inspectCommunicationLog, parseCommunicationCaptureLog, parseCsvLog, parsePlainTextLog } from './communicationLog';

describe('communication log domain', () => {
  it('normalizes mixed newlines, directions, ANSI and HEX without losing source lines', () => {
    const result = parsePlainTextLog('\uFEFF[12:00:00.001] [RX] AA 55\r\n\x1b[31mTX: 01 02\x1b[0m\rplain text', { dataMode: 'auto' });
    expect(result.records.map(record => [record.sourceLine, record.direction, record.hex ?? record.text])).toEqual([[1, 'rx', 'AA 55'], [2, 'tx', '01 02'], [3, 'unknown', 'plain text']]);
    expect(result.records[0].timestamp).toBe('12:00:00.001');
    expect(result.summary).toMatchObject({ rxRecords: 1, txRecords: 1, unknownDirectionRecords: 1, extractedBytes: 4 });
  });

  it('isolates invalid HEX and enforces record and line limits', () => {
    const result = parsePlainTextLog('RX: 01 02\nTX: broken\nRX: 03', { dataMode: 'hex' }, { maxRecords: 2 });
    expect(result.records).toHaveLength(2);
    expect(result.records[1]).toMatchObject({ status: 'invalid', sourceLine: 2 });
    expect(result.diagnostics.map(item => item.code)).toEqual(['invalid_hex', 'record_limit']);
    expect(() => parsePlainTextLog('12345', {}, { maxChars: 4 })).toThrow(/字符上限/);
  });

  it('maps quoted CSV columns and keeps damaged rows', () => {
    const result = parseCsvLog('time,dir,data,channel\n1,RX,"AA,55",uart\n2,TX,broken,uart\n3,RX', { dataMode: 'hex', timestampColumn: 0, directionColumn: 1, dataColumn: 2, channelColumn: 3 });
    expect(result.records[0]).toMatchObject({ timestamp: '1', direction: 'rx', hex: 'AA 55', channel: 'uart' });
    expect(result.records.slice(1).map(record => record.status)).toEqual(['invalid', 'invalid']);
    expect(result.diagnostics.map(item => item.code)).toEqual(['invalid_hex', 'missing_column']);
  });

  it('adapts the existing bounded RX capture without changing its contract', () => {
    const capture = createCommunicationCapture({ transport: 'tcp', sessionId: 'n1', endpoint: '127.0.0.1:9000', events: [{ timestamp: 't1', direction: 'rx', hex: '01 02', peer: 'peer' }] });
    const result = parseCommunicationCaptureLog(capture);
    expect(result.source).toMatchObject({ origin: 'communication-capture', metadata: { sessionId: 'n1', transport: 'tcp' } });
    expect(result.records[0]).toMatchObject({ direction: 'rx', hex: '01 02', peer: 'peer' });
    expect(() => parseCommunicationCaptureLog({ schema: 'wrong' })).toThrow(/损坏/);
  });

  it('returns candidates and evidence instead of silently choosing an adapter', () => {
    const candidates = inspectCommunicationLog('time,dir,data\n1,RX,AA 55');
    expect(candidates[0].adapterId).toBe('csv-v1');
    expect(candidates[0].evidence[0]).toContain('CSV');
  });
});

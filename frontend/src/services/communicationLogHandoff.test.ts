import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMUNICATION_LOG_HANDOFF_KEY, communicationLogHandoffHex, createCommunicationLogHandoff, readCommunicationLogHandoff, writeCommunicationLogHandoff } from './communicationLogHandoff';

describe('communication log tool handoff', () => {
  beforeEach(() => { sessionStorage.clear(); vi.stubGlobal('crypto', { randomUUID: () => 'handoff-1' }); });
  it('preserves direction and source-line evidence in a bounded handoff', () => {
    const value = createCommunicationLogHandoff({ sourceId: 'log-1', sourceName: 'serial.log', now: 1_000, records: [{ sourceLine: 4, direction: 'tx', hex: 'AA BB' }, { sourceLine: 7, direction: 'rx', hex: 'CC' }] });
    writeCommunicationLogHandoff(value); expect(readCommunicationLogHandoff(sessionStorage, 2_000)).toMatchObject({ id: 'handoff-1', byteLength: 3, records: [{ sourceLine: 4, direction: 'tx' }, { sourceLine: 7, direction: 'rx' }] });
    expect(communicationLogHandoffHex(value)).toBe('AA BB\nCC');
  });
  it('skips invalid rows and rejects an empty transfer', () => {
    expect(() => createCommunicationLogHandoff({ sourceId: 'x', sourceName: 'x', records: [{ sourceLine: 1, direction: 'rx', status: 'invalid', hex: 'AA' }, { sourceLine: 2, direction: 'unknown' }] })).toThrow('没有可交接');
  });
  it('clears expired and damaged data', () => {
    const value = createCommunicationLogHandoff({ sourceId: 'x', sourceName: 'x', now: 1_000, records: [{ sourceLine: 1, direction: 'rx', hex: 'AA' }] }); writeCommunicationLogHandoff(value);
    expect(readCommunicationLogHandoff(sessionStorage, Date.parse(value.expiresAt) + 1)).toBeNull(); expect(sessionStorage.getItem(COMMUNICATION_LOG_HANDOFF_KEY)).toBeNull();
    sessionStorage.setItem(COMMUNICATION_LOG_HANDOFF_KEY, '{bad'); expect(readCommunicationLogHandoff()).toBeNull();
  });
});

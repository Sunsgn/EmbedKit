import { describe, expect, it } from 'vitest';
import { parseCsvLog, parsePlainTextLog } from './communicationLog';
import { compareCommunicationLogs, COMMUNICATION_LOG_MAX_COMPARISON_EVIDENCE } from './communicationLogComparison';

describe('communication log comparison', () => {
  it('reports deterministic count, byte, signature and position differences', () => {
    const baseline = parsePlainTextLog('RX: AA\nTX: BB\nRX: AA');
    const current = parsePlainTextLog('RX: AA\nTX: CC\nRX: AA\nRX: DD');
    const compared = compareCommunicationLogs(current, baseline);
    expect(compared.summary).toMatchObject({ records: 1, bytes: 1, rx: 1, tx: 0 });
    expect(compared.added).toEqual(expect.arrayContaining([expect.objectContaining({ direction: 'tx', data: 'CC', count: 1 }), expect.objectContaining({ data: 'DD', count: 1 })]));
    expect(compared.removed).toContainEqual(expect.objectContaining({ direction: 'tx', data: 'BB', count: 1 }));
    expect(compared.positionEvidence[0]).toMatchObject({ index: 2, baselineLine: 2, currentLine: 2 });
  });
  it('degrades confidence across adapters and bounds positional evidence', () => {
    const baseline = parseCsvLog(`data\n${Array.from({ length: COMMUNICATION_LOG_MAX_COMPARISON_EVIDENCE + 5 }, () => 'AA').join('\n')}`, { dataColumn: 0 });
    const current = parsePlainTextLog(Array.from({ length: COMMUNICATION_LOG_MAX_COMPARISON_EVIDENCE + 5 }, () => 'TX: BB').join('\n'));
    const compared = compareCommunicationLogs(current, baseline);
    expect(compared.confidence).toBe('medium'); expect(compared.positionEvidence).toHaveLength(COMMUNICATION_LOG_MAX_COMPARISON_EVIDENCE); expect(compared.evidenceTruncated).toBe(true);
  });
});

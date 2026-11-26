import { describe, expect, it } from 'vitest';
import { parsePlainTextLog } from './communicationLog';
import { communicationLogSubset, filterCommunicationLogRecords } from './communicationLogFilter';

describe('communication log filtering', () => {
  const result = parsePlainTextLog('[01] [RX] AA BB\n[02] [TX] hello motor\n[03] [RX] CC DD\nSYS: damaged', { dataMode: 'hex' });

  it('combines direction, content, data and source-line filters deterministically', () => {
    expect(filterCommunicationLogRecords(result.records, { direction: 'rx', data: 'hex', query: 'cc', sourceLineFrom: 2 }).map(record => record.sourceLine)).toEqual([3]);
    expect(filterCommunicationLogRecords(result.records, { status: 'invalid' }).map(record => record.sourceLine)).toEqual([2, 4]);
  });

  it('builds export evidence from only the filtered records', () => {
    const records = filterCommunicationLogRecords(result.records, { direction: 'rx' });
    const subset = communicationLogSubset(result, records);
    expect(subset.summary).toMatchObject({ totalLines: 2, rxRecords: 2, txRecords: 0, extractedBytes: 4 });
    expect(subset.source.metadata?.filteredFromRecords).toBe(4);
  });
});

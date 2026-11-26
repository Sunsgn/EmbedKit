import type { CommunicationLogParseResult, CommunicationLogRecord, LogDirection } from './communicationLog';

export interface CommunicationLogFilter {
  query?: string;
  direction?: LogDirection | 'all';
  status?: CommunicationLogRecord['status'] | 'all';
  data?: 'all' | 'hex' | 'text';
  sourceLineFrom?: number;
  sourceLineTo?: number;
}

export function filterCommunicationLogRecords(records: CommunicationLogRecord[], filter: CommunicationLogFilter) {
  const query = filter.query?.trim().toLocaleLowerCase() ?? '';
  return records.filter(record => {
    if (filter.direction && filter.direction !== 'all' && record.direction !== filter.direction) return false;
    if (filter.status && filter.status !== 'all' && record.status !== filter.status) return false;
    if (filter.data === 'hex' && !record.hex) return false;
    if (filter.data === 'text' && record.text === undefined) return false;
    if (filter.sourceLineFrom !== undefined && record.sourceLine < filter.sourceLineFrom) return false;
    if (filter.sourceLineTo !== undefined && record.sourceLine > filter.sourceLineTo) return false;
    if (!query) return true;
    return [record.timestamp, record.direction, record.channel, record.peer, record.hex, record.text, record.rawText]
      .some(value => value?.toLocaleLowerCase().includes(query));
  });
}

export function communicationLogSubset(result: CommunicationLogParseResult, records: CommunicationLogRecord[]): CommunicationLogParseResult {
  return {
    ...result,
    source: { ...result.source, metadata: { ...result.source.metadata, filteredFromRecords: result.records.length } },
    records,
    diagnostics: records.flatMap(record => record.diagnostics),
    summary: {
      totalLines: records.length,
      validRecords: records.filter(record => record.status !== 'invalid').length,
      invalidRecords: records.filter(record => record.status === 'invalid').length,
      rxRecords: records.filter(record => record.direction === 'rx').length,
      txRecords: records.filter(record => record.direction === 'tx').length,
      unknownDirectionRecords: records.filter(record => record.direction === 'unknown').length,
      extractedBytes: records.reduce((sum, record) => sum + (record.byteLength ?? 0), 0),
    },
  };
}

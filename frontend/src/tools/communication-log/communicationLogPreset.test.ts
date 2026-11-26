import { describe, expect, it } from 'vitest';
import { normalizeCommunicationLogPreset } from './communicationLogPreset';

describe('communication log parser presets', () => {
  it('keeps only versioned parser configuration', () => {
    expect(normalizeCommunicationLogPreset({ schemaVersion: 1, mode: 'csv', encoding: 'utf-8', dataMode: 'hex', delimiter: ',', hasHeader: true, dataColumn: '3', timestampColumn: '1', directionColumn: '2', channelColumn: '', source: 'private log' })).toEqual({ schemaVersion: 1, mode: 'csv', encoding: 'utf-8', dataMode: 'hex', delimiter: ',', hasHeader: true, dataColumn: '3', timestampColumn: '1', directionColumn: '2', channelColumn: '' });
  });
  it('rejects unsupported versions and unsafe column values', () => {
    expect(normalizeCommunicationLogPreset({ schemaVersion: 2 })).toBeNull();
    expect(normalizeCommunicationLogPreset({ schemaVersion: 1, mode: 'csv', encoding: 'utf-8', dataMode: 'auto', delimiter: ',', hasHeader: true, dataColumn: '-1', timestampColumn: '', directionColumn: '', channelColumn: '' })).toBeNull();
  });
});

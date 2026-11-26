export interface CommunicationLogPresetConfig {
  schemaVersion: 1;
  mode: 'plain-text' | 'csv';
  encoding: 'utf-8' | 'gb18030';
  dataMode: 'auto' | 'hex' | 'text';
  delimiter: ',' | ';' | '\t';
  hasHeader: boolean;
  dataColumn: string;
  timestampColumn: string;
  directionColumn: string;
  channelColumn: string;
}

const options = <T extends string>(value: unknown, values: readonly T[]): value is T => typeof value === 'string' && values.includes(value as T);
const column = (value: unknown) => typeof value === 'string' && /^\d{0,6}$/.test(value) ? value : null;

export function normalizeCommunicationLogPreset(value: unknown): CommunicationLogPresetConfig | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Partial<CommunicationLogPresetConfig>;
  const dataColumn = column(item.dataColumn), timestampColumn = column(item.timestampColumn), directionColumn = column(item.directionColumn), channelColumn = column(item.channelColumn);
  if (item.schemaVersion !== 1 || !options(item.mode, ['plain-text', 'csv']) || !options(item.encoding, ['utf-8', 'gb18030'])
    || !options(item.dataMode, ['auto', 'hex', 'text']) || !options(item.delimiter, [',', ';', '\t']) || typeof item.hasHeader !== 'boolean'
    || dataColumn === null || timestampColumn === null || directionColumn === null || channelColumn === null) return null;
  return { schemaVersion: 1, mode: item.mode, encoding: item.encoding, dataMode: item.dataMode, delimiter: item.delimiter, hasHeader: item.hasHeader, dataColumn, timestampColumn, directionColumn, channelColumn };
}

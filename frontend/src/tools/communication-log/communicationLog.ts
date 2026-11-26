import { normalizeCommunicationCapture, type CommunicationCapture } from '../../services/communicationCapture';

export const COMMUNICATION_LOG_SCHEMA_VERSION = 1 as const;
export const COMMUNICATION_LOG_MAX_CHARS = 16 * 1024 * 1024;
export const COMMUNICATION_LOG_MAX_RECORDS = 200_000;
export const COMMUNICATION_LOG_MAX_LINE_CHARS = 1024 * 1024;

export type LogDirection = 'rx' | 'tx' | 'unknown';
export type LogDiagnosticCode = 'input_too_large' | 'record_limit' | 'line_too_long' | 'invalid_hex' | 'missing_column' | 'invalid_csv' | 'cancelled' | 'damaged_capture';
export interface CommunicationLogSource { schemaVersion: 1; id: string; name: string; origin: 'paste' | 'file' | 'communication-capture'; format: 'plain-text' | 'csv' | 'communication-capture'; encoding: 'utf-8' | 'gb18030'; charLength: number; importedAt: string; truncated: boolean; metadata?: Record<string, string | number | boolean> }
export interface CommunicationLogDiagnostic { code: LogDiagnosticCode; severity: 'warning' | 'error'; message: string; sourceLine?: number; column?: number }
export interface CommunicationLogRecord { id: string; sourceLine: number; timestamp?: string; direction: LogDirection; channel?: string; peer?: string; rawText: string; text?: string; hex?: string; byteLength?: number; status: 'valid' | 'warning' | 'invalid'; diagnostics: CommunicationLogDiagnostic[] }
export interface CommunicationLogParseResult { schemaVersion: 1; source: CommunicationLogSource; adapterId: string; adapterVersion: 1; records: CommunicationLogRecord[]; diagnostics: CommunicationLogDiagnostic[]; summary: { totalLines: number; validRecords: number; invalidRecords: number; rxRecords: number; txRecords: number; unknownDirectionRecords: number; extractedBytes: number } }
export interface LogParseLimits { maxChars?: number; maxRecords?: number; maxLineChars?: number; signal?: AbortSignal }
export interface PlainTextLogConfig { name?: string; origin?: 'paste' | 'file'; encoding?: 'utf-8' | 'gb18030'; dataMode?: 'auto' | 'hex' | 'text'; rxMarkers?: string[]; txMarkers?: string[] }
export interface CsvLogConfig extends PlainTextLogConfig { delimiter?: ',' | ';' | '\t'; hasHeader?: boolean; timestampColumn?: number; directionColumn?: number; dataColumn: number; channelColumn?: number }

const id = (prefix: string) => globalThis.crypto?.randomUUID?.() ?? `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, 'g');
const cleanLine = (value: string) => value.replace(ansi, '').replaceAll('\0', '');
const normalizeLines = (value: string) => value.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
const formatHex = (bytes: number[]) => bytes.map(byte => byte.toString(16).padStart(2, '0').toUpperCase()).join(' ');

function hexBytes(value: string): number[] | null {
  const tokens = value.trim().split(/[\s,;:_-]+/).filter(Boolean).map(token => token.replace(/^0x/i, ''));
  if (!tokens.length || tokens.some(token => !/^[0-9a-f]{2}$/i.test(token))) return null;
  return tokens.map(token => Number.parseInt(token, 16));
}

function direction(value: string, config: PlainTextLogConfig): LogDirection {
  const upper = value.trim().toUpperCase(), matches = (markers: string[]) => markers.some(marker => upper.includes(marker.toUpperCase()));
  if (upper === 'RX') return 'rx';
  if (upper === 'TX') return 'tx';
  if (matches(config.rxMarkers ?? ['[RX]', 'RX:', 'RX '])) return 'rx';
  if (matches(config.txMarkers ?? ['[TX]', 'TX:', 'TX '])) return 'tx';
  return 'unknown';
}

function payload(value: string) {
  return value.replace(/^\s*(?:\[[^\]]+\]\s*)?(?:\[(?:RX|TX|SYS)\]|(?:RX|TX|SYS)\s*:?)?\s*/i, '').trim();
}
function timestamp(value: string) { const match = value.match(/^\s*\[([^\]]+)\]/); return match && !/^(?:RX|TX|SYS)$/i.test(match[1].trim()) ? match[1].trim() : undefined; }

function source(name: string, origin: CommunicationLogSource['origin'], format: CommunicationLogSource['format'], encoding: CommunicationLogSource['encoding'], charLength: number, truncated = false, metadata?: CommunicationLogSource['metadata']): CommunicationLogSource {
  return { schemaVersion: 1, id: id('log'), name, origin, format, encoding, charLength, importedAt: new Date().toISOString(), truncated, ...(metadata ? { metadata } : {}) };
}

function finish(logSource: CommunicationLogSource, adapterId: string, records: CommunicationLogRecord[], diagnostics: CommunicationLogDiagnostic[], totalLines: number): CommunicationLogParseResult {
  return { schemaVersion: 1, source: logSource, adapterId, adapterVersion: 1, records, diagnostics, summary: { totalLines, validRecords: records.filter(record => record.status !== 'invalid').length, invalidRecords: records.filter(record => record.status === 'invalid').length, rxRecords: records.filter(record => record.direction === 'rx').length, txRecords: records.filter(record => record.direction === 'tx').length, unknownDirectionRecords: records.filter(record => record.direction === 'unknown').length, extractedBytes: records.reduce((sum, record) => sum + (record.byteLength ?? 0), 0) } };
}

function limits(value: string, options: LogParseLimits) {
  if (options.signal?.aborted) throw new Error('日志解析已取消');
  if (value.length > (options.maxChars ?? COMMUNICATION_LOG_MAX_CHARS)) throw new Error(`日志超过 ${options.maxChars ?? COMMUNICATION_LOG_MAX_CHARS} 字符上限`);
}

export function parsePlainTextLog(value: string, config: PlainTextLogConfig = {}, options: LogParseLimits = {}): CommunicationLogParseResult {
  limits(value, options); const lines = normalizeLines(value), records: CommunicationLogRecord[] = [], diagnostics: CommunicationLogDiagnostic[] = [], maxRecords = options.maxRecords ?? COMMUNICATION_LOG_MAX_RECORDS, maxLine = options.maxLineChars ?? COMMUNICATION_LOG_MAX_LINE_CHARS;
  for (let index = 0; index < lines.length; index += 1) {
    if (options.signal?.aborted) throw new Error('日志解析已取消'); if (!lines[index].trim()) continue;
    if (records.length >= maxRecords) { diagnostics.push({ code: 'record_limit', severity: 'warning', message: `记录超过 ${maxRecords} 条上限，后续内容未解析`, sourceLine: index + 1 }); break; }
    const rawText = lines[index], cleaned = cleanLine(rawText), data = payload(cleaned), rowDiagnostics: CommunicationLogDiagnostic[] = [], dir = direction(cleaned, config);
    if (rawText.length > maxLine) rowDiagnostics.push({ code: 'line_too_long', severity: 'error', message: `单行超过 ${maxLine} 字符上限`, sourceLine: index + 1, column: maxLine + 1 });
    const bytes = rowDiagnostics.length ? null : hexBytes(data), mode = config.dataMode ?? 'auto';
    if (mode === 'hex' && !bytes) rowDiagnostics.push({ code: 'invalid_hex', severity: 'error', message: '数据不是有效的两位HEX字节序列', sourceLine: index + 1 });
    const time = timestamp(cleaned); records.push({ id: id('record'), sourceLine: index + 1, direction: dir, rawText, ...(time ? { timestamp: time } : {}), ...(bytes ? { hex: formatHex(bytes), byteLength: bytes.length } : { text: data }), status: rowDiagnostics.some(item => item.severity === 'error') ? 'invalid' : 'valid', diagnostics: rowDiagnostics }); diagnostics.push(...rowDiagnostics);
  }
  return finish(source(config.name ?? '粘贴文本', config.origin ?? 'paste', 'plain-text', config.encoding ?? 'utf-8', value.length, diagnostics.some(item => item.code === 'record_limit')), 'plain-text-v1', records, diagnostics, lines.length);
}

function csvCells(line: string, delimiter: string): string[] | null {
  const cells: string[] = []; let value = '', quoted = false;
  for (let index = 0; index < line.length; index += 1) { const char = line[index]; if (char === '"') { if (quoted && line[index + 1] === '"') { value += '"'; index += 1; } else quoted = !quoted; } else if (char === delimiter && !quoted) { cells.push(value); value = ''; } else value += char; }
  if (quoted) return null; cells.push(value); return cells;
}

export function parseCsvLog(value: string, config: CsvLogConfig, options: LogParseLimits = {}): CommunicationLogParseResult {
  limits(value, options); const lines = normalizeLines(value), records: CommunicationLogRecord[] = [], diagnostics: CommunicationLogDiagnostic[] = [], delimiter = config.delimiter ?? ',', start = config.hasHeader === false ? 0 : 1, maxRecords = options.maxRecords ?? COMMUNICATION_LOG_MAX_RECORDS, maxLine = options.maxLineChars ?? COMMUNICATION_LOG_MAX_LINE_CHARS;
  for (let index = start; index < lines.length; index += 1) {
    if (options.signal?.aborted) throw new Error('日志解析已取消'); if (!lines[index].trim()) continue; if (records.length >= maxRecords) { diagnostics.push({ code: 'record_limit', severity: 'warning', message: `记录超过 ${maxRecords} 条上限`, sourceLine: index + 1 }); break; }
    const rowDiagnostics: CommunicationLogDiagnostic[] = [];
    if (lines[index].length > maxLine) rowDiagnostics.push({ code: 'line_too_long', severity: 'error', message: `单行超过 ${maxLine} 字符上限`, sourceLine: index + 1, column: maxLine + 1 });
    const cells = rowDiagnostics.length ? null : csvCells(lines[index], delimiter);
    if (!cells && !rowDiagnostics.length) rowDiagnostics.push({ code: 'invalid_csv', severity: 'error', message: 'CSV引号未闭合', sourceLine: index + 1 });
    const data = cells?.[config.dataColumn]; if (cells && data === undefined) rowDiagnostics.push({ code: 'missing_column', severity: 'error', message: `缺少数据列 ${config.dataColumn + 1}`, sourceLine: index + 1 });
    const directionValue = config.directionColumn === undefined ? '' : cells?.[config.directionColumn] ?? '', dir = direction(directionValue, config), bytes = data === undefined ? null : hexBytes(data), mode = config.dataMode ?? 'auto';
    if (data !== undefined && mode === 'hex' && !bytes) rowDiagnostics.push({ code: 'invalid_hex', severity: 'error', message: '数据列不是有效HEX', sourceLine: index + 1 });
    records.push({ id: id('record'), sourceLine: index + 1, direction: dir, rawText: lines[index], ...(config.timestampColumn !== undefined && cells?.[config.timestampColumn] ? { timestamp: cells[config.timestampColumn] } : {}), ...(config.channelColumn !== undefined && cells?.[config.channelColumn] ? { channel: cells[config.channelColumn] } : {}), ...(bytes ? { hex: formatHex(bytes), byteLength: bytes.length } : data !== undefined ? { text: data } : {}), status: rowDiagnostics.length ? 'invalid' : 'valid', diagnostics: rowDiagnostics }); diagnostics.push(...rowDiagnostics);
  }
  return finish(source(config.name ?? 'CSV日志', config.origin ?? 'file', 'csv', config.encoding ?? 'utf-8', value.length, diagnostics.some(item => item.code === 'record_limit')), 'csv-v1', records, diagnostics, lines.length);
}

export function parseCommunicationCaptureLog(value: unknown): CommunicationLogParseResult {
  const capture = normalizeCommunicationCapture(value); if (!capture) throw new Error('通信捕获数据损坏或版本不兼容');
  const records = capture.records.map((record, index): CommunicationLogRecord => ({ id: id('record'), sourceLine: index + 1, timestamp: record.timestamp, direction: 'rx', peer: record.peer, rawText: record.hex, hex: record.hex, byteLength: record.byteLength, status: 'valid', diagnostics: [] }));
  return finish(source(capture.endpoint, 'communication-capture', 'communication-capture', 'utf-8', records.reduce((sum, record) => sum + record.rawText.length, 0), capture.truncated, { captureId: capture.id, sessionId: capture.sessionId, endpoint: capture.endpoint, transport: capture.transport, capturedAt: capture.capturedAt, skippedRecords: capture.skippedRecords }), 'communication-capture-v1', records, [], records.length);
}

export function inspectCommunicationLog(value: string) {
  const preview = normalizeLines(value).filter(line => line.trim()).slice(0, 200), csv = preview.filter(line => csvCells(line, ',')?.length && (csvCells(line, ',')?.length ?? 0) > 1).length, tagged = preview.filter(line => /\[(?:RX|TX)\]|(?:^|\s)(?:RX|TX)\s*:/i.test(line)).length;
  return [{ adapterId: 'csv-v1', confidence: preview.length ? csv / preview.length : 0, evidence: [`${csv}/${preview.length} 行包含多个CSV列`] }, { adapterId: 'plain-text-v1', confidence: preview.length ? Math.max(tagged / preview.length, csv ? 0.2 : 0.5) : 0, evidence: [`${tagged}/${preview.length} 行包含RX/TX标识`] }].sort((a, b) => b.confidence - a.confidence);
}

export function communicationCaptureToLog(capture: CommunicationCapture) { return parseCommunicationCaptureLog(capture); }

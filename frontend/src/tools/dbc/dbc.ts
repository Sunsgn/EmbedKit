import { parseHexBytes } from '../../utils/embeddedTools';

export interface DbcMultiplexRange { minimum: number; maximum: number }
export interface DbcSignal { name: string; startBit: number; length: number; littleEndian: boolean; signed: boolean; factor: number; offset: number; minimum: number; maximum: number; unit: string; receivers: string[]; values: Record<string, string>; multiplex?: { role: 'multiplexor' } | { role: 'multiplexed'; value?: number; selector?: string; ranges?: DbcMultiplexRange[] } }
export interface DbcMessage { id: number; rawId: number; extended: boolean; name: string; dlc: number; transmitter: string; signals: DbcSignal[] }
export interface DbcDatabase { messages: DbcMessage[]; signalCount: number; warnings: string[] }
export interface DecodedSignal { signal: DbcSignal; raw: number; value: number; text?: string; inRange: boolean }
export interface CanLogFrame { line: number; timestamp?: number; channel: string; id: number; extended: boolean; data: Uint8Array; raw: string }
export interface CanLogError { line: number; message: string; raw: string }
export interface CanLogAnalysis { frames: CanLogFrame[]; errors: CanLogError[]; errorCount: number; ignored: number; truncated: boolean }
export interface CanLogColumnMapping { idColumn: string; dataColumn: string; timestampColumn?: string; channelColumn?: string; timestampMultiplier: number }
export interface DecodedCanLogRow { line: number; timestamp?: number; channel: string; id: number; extended: boolean; message: string; signal: string; raw: number; value: number; unit: string; text?: string; inRange: boolean }
export interface CanSignalSeriesPoint { x: number; line: number; timestamp?: number; value: number; raw: number; inRange: boolean }

export function parseDbc(source: string): DbcDatabase {
  if (source.length > 10 * 1024 * 1024) throw new Error('DBC 文件超过 10 MiB 浏览器解析上限');
  const messages: DbcMessage[] = [], warnings: string[] = []; let current: DbcMessage | null = null;
  const values: Array<{ id: number; signal: string; entries: Record<string, string> }> = [];
  const multiplexRanges: Array<{ line: number; id: number; signal: string; selector: string; ranges: DbcMultiplexRange[] }> = [];
  for (const [index, rawLine] of source.split(/\r?\n/).entries()) {
    const line = rawLine.trim(); if (!line) continue;
    const message = line.match(/^BO_\s+(\d+)\s+([^:]+):\s+(\d+)\s+(\S+)/);
    if (message) { const rawId = Number(message[1]), extended = rawId > 0x1fffffff, id = extended ? rawId & 0x1fffffff : rawId, dlc = Number(message[3]); if (dlc < 0 || dlc > 64) { warnings.push(`第 ${index + 1} 行消息 DLC ${dlc} 无效，已跳过`); current = null; continue; } current = { rawId, id, extended, name: message[2].trim(), dlc, transmitter: message[4], signals: [] }; messages.push(current); continue; }
    const signal = line.match(/^SG_\s+(\w+)(?:\s+([mM]\d*))?\s*:\s*(\d+)\|(\d+)@([01])([+-])\s+\(([-+\d.eE]+),([-+\d.eE]+)\)\s+\[([-+\d.eE]+)\|([-+\d.eE]+)\]\s+"([^"]*)"\s*(.*)$/);
    if (signal && current) { const length = Number(signal[4]), marker = signal[2]; if (length < 1 || length > 53) { warnings.push(`第 ${index + 1} 行信号 ${signal[1]} 位宽超出 1–53，已跳过`); continue; } current.signals.push({ name: signal[1], startBit: Number(signal[3]), length, littleEndian: signal[5] === '1', signed: signal[6] === '-', factor: Number(signal[7]), offset: Number(signal[8]), minimum: Number(signal[9]), maximum: Number(signal[10]), unit: signal[11], receivers: signal[12].split(',').map(item => item.trim()).filter(Boolean), values: {}, ...(marker === 'M' ? { multiplex: { role: 'multiplexor' as const } } : marker?.startsWith('m') ? { multiplex: { role: 'multiplexed' as const, value: Number(marker.slice(1)) } } : {}) }); continue; }
    const enumeration = line.match(/^VAL_\s+(\d+)\s+(\w+)\s+(.+);$/);
    if (enumeration) { const entries: Record<string, string> = {}; for (const entry of enumeration[3].matchAll(/(-?\d+)\s+"([^"]*)"/g)) entries[entry[1]] = entry[2]; values.push({ id: Number(enumeration[1]), signal: enumeration[2], entries }); }
    const rangeDeclaration = line.match(/^SG_MUL_VAL_\s+(\d+)\s+(\w+)\s+(\w+)\s+(.+);$/);
    if (rangeDeclaration) {
      const ranges: DbcMultiplexRange[] = []; let invalid = false;
      for (const token of rangeDeclaration[4].split(',')) {
        const match = token.trim().match(/^(-?\d+)(?:\s*-\s*(-?\d+))?$/);
        if (!match) { invalid = true; break; }
        const minimum = Number(match[1]), maximum = match[2] === undefined ? minimum : Number(match[2]);
        if (!Number.isSafeInteger(minimum) || !Number.isSafeInteger(maximum) || minimum > maximum) { invalid = true; break; }
        ranges.push({ minimum, maximum });
      }
      if (invalid || !ranges.length) warnings.push(`第 ${index + 1} 行 SG_MUL_VAL_ 区间无效，已忽略`);
      else multiplexRanges.push({ line: index + 1, id: Number(rangeDeclaration[1]), signal: rangeDeclaration[2], selector: rangeDeclaration[3], ranges });
    }
  }
  for (const item of values) { const message = messages.find(candidate => candidate.rawId === item.id || candidate.id === item.id), signal = message?.signals.find(candidate => candidate.name === item.signal); if (signal) signal.values = item.entries; else warnings.push(`枚举 ${item.id}.${item.signal} 未找到对应信号`); }
  for (const declaration of multiplexRanges) {
    const message = messages.find((candidate) => candidate.rawId === declaration.id || candidate.id === declaration.id);
    const signal = message?.signals.find((candidate) => candidate.name === declaration.signal);
    const selector = message?.signals.find((candidate) => candidate.name === declaration.selector);
    if (!message || !signal) { warnings.push(`第 ${declaration.line} 行 SG_MUL_VAL_ 未找到消息或信号 ${declaration.id}.${declaration.signal}`); continue; }
    if (!selector || selector.multiplex?.role !== 'multiplexor') { warnings.push(`第 ${declaration.line} 行 selector ${declaration.selector} 不是消息 ${message.name} 的 multiplexor`); continue; }
    const maximum = 2 ** selector.length - 1;
    if (declaration.ranges.some((range) => range.minimum < 0 || range.maximum > maximum)) { warnings.push(`第 ${declaration.line} 行复用区间超出 selector ${declaration.selector} 的 0–${maximum} 范围`); continue; }
    if (signal.multiplex?.role === 'multiplexor') { warnings.push(`第 ${declaration.line} 行不能把 multiplexor ${signal.name} 同时定义为分支信号`); continue; }
    if (signal.multiplex?.role === 'multiplexed' && signal.multiplex.selector && signal.multiplex.selector !== selector.name) { warnings.push(`第 ${declaration.line} 行信号 ${signal.name} 引用了不同 selector，已忽略`); continue; }
    const existing = signal.multiplex?.role === 'multiplexed' ? signal.multiplex.ranges ?? [] : [];
    signal.multiplex = { role: 'multiplexed', value: signal.multiplex?.role === 'multiplexed' ? signal.multiplex.value : undefined, selector: selector.name, ranges: [...existing, ...declaration.ranges] };
  }
  for (const message of messages) { const selectors = message.signals.filter(signal => signal.multiplex?.role === 'multiplexor'), multiplexed = message.signals.filter(signal => signal.multiplex?.role === 'multiplexed'); if (selectors.length > 1) warnings.push(`消息 ${message.name} 定义了 ${selectors.length} 个 multiplexor，解码将拒绝该消息`); if (multiplexed.length && !selectors.length) warnings.push(`消息 ${message.name} 包含 ${multiplexed.length} 个复用信号但没有 multiplexor，解码将拒绝该消息`); }
  if (!messages.length) throw new Error('未在 DBC 中找到有效 BO_ 消息定义');
  return { messages, signalCount: messages.reduce((sum, item) => sum + item.signals.length, 0), warnings };
}

function extractRaw(data: Uint8Array, signal: DbcSignal) {
  let raw = 0;
  if (signal.littleEndian) { for (let index = 0; index < signal.length; index += 1) { const bit = signal.startBit + index; if (bit >= data.length * 8) throw new Error(`${signal.name} 超出数据帧范围`); raw += ((data[Math.floor(bit / 8)] >>> (bit % 8)) & 1) * 2 ** index; } }
  else { let bit = signal.startBit; for (let index = 0; index < signal.length; index += 1) { if (bit < 0 || bit >= data.length * 8) throw new Error(`${signal.name} 超出数据帧范围`); raw = raw * 2 + ((data[Math.floor(bit / 8)] >>> (bit % 8)) & 1); bit = bit % 8 === 0 ? bit + 15 : bit - 1; } }
  if (signal.signed && raw >= 2 ** (signal.length - 1)) raw -= 2 ** signal.length;
  return raw;
}
export function decodeDbcMessage(message: DbcMessage, dataValue: string) {
  const data = parseHexBytes(dataValue); if (data.length !== message.dlc) throw new Error(`消息 ${message.name} 需要 ${message.dlc} 字节，实际 ${data.length} 字节`);
  const selectors = message.signals.filter(signal => signal.multiplex?.role === 'multiplexor'), multiplexed = message.signals.filter(signal => signal.multiplex?.role === 'multiplexed');
  if (selectors.length > 1) throw new Error(`消息 ${message.name} 定义了多个 multiplexor，无法确定复用分支`);
  if (multiplexed.length && !selectors.length) throw new Error(`消息 ${message.name} 的复用信号缺少 multiplexor`);
  const selectorRaw = selectors[0] ? extractRaw(data, selectors[0]) : undefined, inactiveSignals: string[] = [];
  const signals: DecodedSignal[] = [];
  for (const signal of message.signals) {
    if (signal.multiplex?.role === 'multiplexed') {
      const active = signal.multiplex.ranges?.length
        ? signal.multiplex.ranges.some((range) => selectorRaw !== undefined && selectorRaw >= range.minimum && selectorRaw <= range.maximum)
        : signal.multiplex.value === selectorRaw;
      if (!active) { inactiveSignals.push(signal.name); continue; }
    }
    const raw = signal === selectors[0] ? selectorRaw! : extractRaw(data, signal), value = raw * signal.factor + signal.offset;
    signals.push({ signal, raw, value, text: signal.values[String(raw)], inRange: value >= signal.minimum && value <= signal.maximum });
  }
  return { message, data, signals, multiplexor: selectors[0] ? { signal: selectors[0], raw: selectorRaw! } : null, inactiveSignals };
}
export function findDbcMessage(database: DbcDatabase, id: number, extended?: boolean) { return database.messages.find(item => item.id === id && (extended === undefined || item.extended === extended)) ?? null; }

const parseCanId = (value: string) => {
  const clean = value.trim(); if (!/^(?:0x)?[\da-f]+$/i.test(clean)) throw new Error('CAN ID 格式无效');
  const id = Number.parseInt(clean.replace(/^0x/i, ''), 16); if (!Number.isInteger(id) || id < 0 || id > 0x1fffffff) throw new Error('CAN ID 超出 29 位范围'); return id;
};
const parseLogData = (value: string) => { const data = parseHexBytes(value.replace(/\s+/g, '')); if (data.length > 64) throw new Error('数据超过 64 字节'); return data; };

export function normalizeCanLogColumnMapping(value: unknown): CanLogColumnMapping | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Partial<CanLogColumnMapping>;
  if (typeof item.idColumn !== 'string' || !item.idColumn.trim() || item.idColumn.length > 80 || typeof item.dataColumn !== 'string' || !item.dataColumn.trim() || item.dataColumn.length > 80) return null;
  if (item.timestampColumn !== undefined && (typeof item.timestampColumn !== 'string' || item.timestampColumn.length > 80)) return null;
  if (item.channelColumn !== undefined && (typeof item.channelColumn !== 'string' || item.channelColumn.length > 80)) return null;
  if (typeof item.timestampMultiplier !== 'number' || !Number.isFinite(item.timestampMultiplier) || item.timestampMultiplier <= 0 || item.timestampMultiplier > 1_000_000) return null;
  return { idColumn: item.idColumn.trim(), dataColumn: item.dataColumn.trim(), timestampColumn: item.timestampColumn?.trim() || undefined, channelColumn: item.channelColumn?.trim() || undefined, timestampMultiplier: item.timestampMultiplier };
}

function splitCanCsv(line: string) {
  const cells: string[] = []; let value = '', quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') { value += '"'; index += 1; } else quoted = !quoted;
    } else if (character === ',' && !quoted) { cells.push(value.trim()); value = ''; } else value += character;
  }
  if (quoted) throw new Error('CSV 引号没有闭合');
  cells.push(value.trim()); return cells;
}

/** Parses common candump hash/bracket logs and CSV exports while isolating malformed rows. */
export function parseCanLog(source: string, columnMapping?: CanLogColumnMapping): CanLogAnalysis {
  if (source.length > 5 * 1024 * 1024) throw new Error('CAN 日志超过 5 MiB 浏览器解析上限');
  const lines = source.split(/\r?\n/), frames: CanLogFrame[] = [], errors: CanLogError[] = []; let errorCount = 0, ignored = 0, header: Record<string, number> | null = null, truncated = false;
  const mapping = columnMapping ? normalizeCanLogColumnMapping(columnMapping) : null;
  if (columnMapping && !mapping) throw new Error('CAN 日志列映射无效');
  let mappedIndexes: { id: number; data: number; time?: number; channel?: number } | null = null, mappedHeaderLine = -1;
  if (mapping) {
    mappedHeaderLine = lines.findIndex((line) => line.trim() && !line.trim().startsWith('//') && !line.trim().startsWith(';'));
    if (mappedHeaderLine < 0) throw new Error('CAN 日志为空');
    const headings = splitCanCsv(lines[mappedHeaderLine]).map((item) => item.trim().toLowerCase());
    const find = (name: string | undefined) => name ? headings.indexOf(name.toLowerCase()) : -1;
    const id = find(mapping.idColumn), data = find(mapping.dataColumn), time = find(mapping.timestampColumn), channel = find(mapping.channelColumn);
    if (id < 0 || data < 0) throw new Error(`映射表头缺少 ${id < 0 ? mapping.idColumn : mapping.dataColumn} 列`);
    if (mapping.timestampColumn && time < 0) throw new Error(`映射表头缺少 ${mapping.timestampColumn} 列`);
    if (mapping.channelColumn && channel < 0) throw new Error(`映射表头缺少 ${mapping.channelColumn} 列`);
    mappedIndexes = { id, data, ...(time >= 0 ? { time } : {}), ...(channel >= 0 ? { channel } : {}) };
  }
  for (const [offset, original] of lines.entries()) {
    const line = original.trim(), lineNumber = offset + 1; if (!line || line.startsWith('//') || line.startsWith(';')) { ignored += 1; continue; }
    if (frames.length >= 100000) { truncated = true; break; }
    try {
      const columns = splitCanCsv(line);
      if (mapping && mappedIndexes) {
        if (offset === mappedHeaderLine) { ignored += 1; continue; }
        const idText = columns[mappedIndexes.id] ?? '', dataText = columns[mappedIndexes.data] ?? '';
        let timestamp: number | undefined;
        if (mappedIndexes.time !== undefined && columns[mappedIndexes.time]) {
          timestamp = Number(columns[mappedIndexes.time]) * mapping.timestampMultiplier;
          if (!Number.isFinite(timestamp)) throw new Error('时间戳无效');
        }
        const channel = mappedIndexes.channel === undefined ? '' : columns[mappedIndexes.channel] ?? '';
        const id = parseCanId(idText), data = parseLogData(dataText);
        frames.push({ line: lineNumber, timestamp, channel, id, extended: id > 0x7ff || idText.replace(/^0x/i, '').length > 3, data, raw: original });
        continue;
      }
      if (!header && columns.length >= 2 && columns.some(item => /^(?:timestamp|time|channel|interface|can_id|id|data|payload)$/i.test(item))) { header = {}; columns.forEach((item, index) => { header![item.toLowerCase()] = index; }); ignored += 1; continue; }
      let timestamp: number | undefined, channel = '', idText = '', dataText = '';
      if (header) {
        const at = (...names: string[]) => names.map(name => header![name]).find(index => index !== undefined);
        const timeIndex = at('timestamp', 'time'), channelIndex = at('channel', 'interface'), idIndex = at('can_id', 'id'), dataIndex = at('data', 'payload');
        if (idIndex === undefined || dataIndex === undefined) throw new Error('CSV 表头必须包含 ID 与 Data/Payload 列');
        if (timeIndex !== undefined && columns[timeIndex]) { timestamp = Number(columns[timeIndex]); if (!Number.isFinite(timestamp)) throw new Error('时间戳无效'); }
        channel = channelIndex === undefined ? '' : columns[channelIndex] ?? ''; idText = columns[idIndex] ?? ''; dataText = columns[dataIndex] ?? '';
      } else {
        const hash = line.match(/^(?:\(([\d.]+)\)\s+)?(\S+)\s+([\da-f]{3,8})#(?:#([\da-f]))?([\da-f]*)$/i);
        const bracket = line.match(/^(?:\(([\d.]+)\)|([\d.]+))?\s*(\S+)\s+([\da-f]{3,8})\s+\[(\d{1,2})\]\s+(.+)$/i);
        if (hash) { if (hash[1]) timestamp = Number(hash[1]); channel = hash[2]; idText = hash[3]; dataText = hash[5]; }
        else if (bracket) { const declared = Number(bracket[5]); timestamp = bracket[1] || bracket[2] ? Number(bracket[1] || bracket[2]) : undefined; channel = bracket[3]; idText = bracket[4]; dataText = bracket[6]; const actual = dataText.trim().split(/\s+/).filter(Boolean).length; if (actual !== declared) throw new Error(`DLC 声明 ${declared}，实际 ${actual} 字节`); }
        else throw new Error('不支持的日志行格式');
      }
      const id = parseCanId(idText), data = parseLogData(dataText); frames.push({ line: lineNumber, timestamp, channel, id, extended: id > 0x7ff || idText.replace(/^0x/i, '').length > 3, data, raw: original });
    } catch (reason) { errorCount += 1; if (errors.length < 1000) errors.push({ line: lineNumber, message: reason instanceof Error ? reason.message : String(reason), raw: original }); }
  }
  return { frames, errors, errorCount, ignored, truncated };
}

export function filterCanLogFrames(frames: CanLogFrame[], options: { id?: string; startTime?: number; endTime?: number }) {
  const id = options.id?.trim() ? parseCanId(options.id) : undefined;
  return frames.filter(frame => (id === undefined || frame.id === id) && (options.startTime === undefined || (frame.timestamp !== undefined && frame.timestamp >= options.startTime)) && (options.endTime === undefined || (frame.timestamp !== undefined && frame.timestamp <= options.endTime)));
}

export function decodeCanLog(database: DbcDatabase, frames: CanLogFrame[]) {
  const rows: DecodedCanLogRow[] = [], errors: CanLogError[] = []; let unmatched = 0, failed = 0, outOfRange = 0, multiplexSkipped = 0, truncated = false;
  for (const frame of frames) {
    const message = findDbcMessage(database, frame.id, frame.extended) ?? findDbcMessage(database, frame.id);
    if (!message) { unmatched += 1; continue; }
    try {
      const decoded = decodeDbcMessage(message, Array.from(frame.data, byte => byte.toString(16).padStart(2, '0')).join(''));
      multiplexSkipped += decoded.inactiveSignals.length;
      for (const item of decoded.signals) { if (rows.length >= 200000) { truncated = true; break; } if (!item.inRange) outOfRange += 1; rows.push({ line: frame.line, timestamp: frame.timestamp, channel: frame.channel, id: frame.id, extended: frame.extended, message: message.name, signal: item.signal.name, raw: item.raw, value: item.value, unit: item.signal.unit, text: item.text, inRange: item.inRange }); }
      if (truncated) break;
    } catch (reason) { failed += 1; if (errors.length < 1000) errors.push({ line: frame.line, message: reason instanceof Error ? reason.message : String(reason), raw: frame.raw }); }
  }
  return { rows, unmatched, failed, outOfRange, multiplexSkipped, errors, truncated };
}

export const canSignalSeriesKey = (row: Pick<DecodedCanLogRow, 'message' | 'signal'>) => `${row.message}\u0000${row.signal}`;

export function buildCanSignalSeries(rows: DecodedCanLogRow[], key: string, maxPoints = 2000) {
  if (!Number.isInteger(maxPoints) || maxPoints < 100 || maxPoints > 10000) throw new Error('曲线点数上限必须是 100 到 10000');
  const selected = rows.filter((row) => canSignalSeriesKey(row) === key);
  if (!selected.length) throw new Error('没有匹配的解码信号数据');
  const timestampComplete = selected.every((row) => row.timestamp !== undefined);
  const source: CanSignalSeriesPoint[] = selected.map((row) => ({ x: timestampComplete ? row.timestamp! : row.line, line: row.line, timestamp: row.timestamp, value: row.value, raw: row.raw, inRange: row.inRange }));
  let points = source;
  if (source.length > maxPoints) {
    const buckets = Math.max(1, Math.floor(maxPoints / 4)), bucketSize = Math.ceil(source.length / buckets), sampled: CanSignalSeriesPoint[] = [];
    for (let start = 0; start < source.length && sampled.length < maxPoints; start += bucketSize) {
      const bucket = source.slice(start, Math.min(source.length, start + bucketSize));
      const candidates = [bucket[0], bucket.reduce((minimum, point) => point.value < minimum.value ? point : minimum), bucket.reduce((maximum, point) => point.value > maximum.value ? point : maximum), bucket.at(-1)!];
      for (const point of [...new Set(candidates)].sort((left, right) => bucket.indexOf(left) - bucket.indexOf(right))) {
        if (sampled.length < maxPoints) sampled.push(point);
      }
    }
    points = sampled;
  }
  const [message, signal] = key.split('\u0000');
  return {
    schema: 'embedkit.can-signal-series.v1' as const,
    version: 1 as const,
    message, signal, unit: selected[0].unit,
    xSource: timestampComplete ? 'timestamp' as const : 'source-line' as const,
    originalPoints: source.length, outputPoints: points.length, downsampled: points.length < source.length,
    minimum: Math.min(...source.map((point) => point.value)), maximum: Math.max(...source.map((point) => point.value)),
    outOfRangePoints: source.filter((point) => !point.inRange).length,
    points,
    boundary: timestampComplete ? '横轴使用日志时间戳。' : '至少一个样本缺少时间戳，横轴明确退化为原始日志行号。',
  };
}

export function canSignalSeriesCsv(series: ReturnType<typeof buildCanSignalSeries>) {
  const cell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
  return [
    ['x', 'source_line', 'timestamp', 'value', 'raw', 'in_range'],
    ...series.points.map((point) => [point.x, point.line, point.timestamp ?? '', point.value, point.raw, point.inRange]),
  ].map((row) => row.map(cell).join(',')).join('\n');
}

import { describe, expect, it } from 'vitest';
import { buildCanSignalSeries, canSignalSeriesCsv, canSignalSeriesKey, decodeCanLog, decodeDbcMessage, filterCanLogFrames, findDbcMessage, normalizeCanLogColumnMapping, parseCanLog, parseDbc, type DecodedCanLogRow } from './dbc';

const sample = `BO_ 256 Engine: 8 ECU
 SG_ Speed : 0|16@1+ (0.1,0) [0|250] "km/h" Dash
 SG_ Temp : 23|8@0- (1,-40) [-40|215] "C" Dash
VAL_ 256 Speed 0 "Stopped" 1000 "Moving";`;
describe('CAN DBC tool domain', () => {
  it('parses messages, signals and value tables', () => { const db = parseDbc(sample); expect(db).toMatchObject({ signalCount: 2 }); expect(findDbcMessage(db, 256)?.signals[0].values).toEqual({ '0': 'Stopped', '1000': 'Moving' }); });
  it('decodes Intel and Motorola signals with scaling and signed values', () => { const message = parseDbc(sample).messages[0]; const result = decodeDbcMessage(message, 'E8 03 FF 00 00 00 00 00'); expect(result.signals[0]).toMatchObject({ raw: 1000, value: 100, text: 'Moving', inRange: true }); expect(result.signals[1]).toMatchObject({ raw: -1, value: -41, inRange: false }); });
  it('handles DBC extended identifiers', () => { const db = parseDbc('BO_ 2147483939 Extended: 1 ECU\n SG_ Flag : 0|1@1+ (1,0) [0|1] "" ECU'); expect(db.messages[0]).toMatchObject({ id: 291, extended: true }); });
  it('decodes only the active standard multiplex branch', () => {
    const database = parseDbc(`BO_ 512 Status: 3 ECU
 SG_ Mode M : 0|8@1+ (1,0) [0|2] "" Dash
 SG_ Voltage m1 : 8|16@1+ (0.1,0) [0|1000] "V" Dash
 SG_ Current m2 : 8|16@1+ (0.01,0) [0|100] "A" Dash
 SG_ Alive : 23|1@1+ (1,0) [0|1] "" Dash`), message = database.messages[0];
    expect(message.signals.map(signal => signal.multiplex)).toEqual([{ role: 'multiplexor' }, { role: 'multiplexed', value: 1 }, { role: 'multiplexed', value: 2 }, undefined]);
    const branch1 = decodeDbcMessage(message, '01 E8 03');
    expect(branch1.signals.map(item => item.signal.name)).toEqual(['Mode', 'Voltage', 'Alive']);
    expect(branch1.inactiveSignals).toEqual(['Current']);
    expect(branch1.signals.find(item => item.signal.name === 'Voltage')?.value).toBe(100);
    const branch2 = decodeDbcMessage(message, '02 E8 03');
    expect(branch2.signals.map(item => item.signal.name)).toEqual(['Mode', 'Current', 'Alive']);
    const batch = decodeCanLog(database, parseCanLog('can0 200#01E803').frames);
    expect(batch).toMatchObject({ multiplexSkipped: 1, failed: 0 });
    expect(batch.rows.map(row => row.signal)).toEqual(['Mode', 'Voltage', 'Alive']);
  });
  it('rejects ambiguous multiplex definitions instead of decoding overlapping bits', () => {
    const missing = parseDbc('BO_ 1 Bad: 1 ECU\n SG_ Branch m1 : 0|8@1+ (1,0) [0|255] "" ECU');
    expect(missing.warnings[0]).toContain('没有 multiplexor');
    expect(() => decodeDbcMessage(missing.messages[0], '01')).toThrow('缺少 multiplexor');
    const duplicate = parseDbc('BO_ 1 Bad: 1 ECU\n SG_ A M : 0|4@1+ (1,0) [0|15] "" ECU\n SG_ B M : 4|4@1+ (1,0) [0|15] "" ECU');
    expect(() => decodeDbcMessage(duplicate.messages[0], '11')).toThrow('多个 multiplexor');
  });
  it('decodes SG_MUL_VAL_ single values and closed selector ranges', () => {
    const database = parseDbc(`BO_ 600 ExtendedMux: 2 ECU
 SG_ Mode M : 0|4@1+ (1,0) [0|15] "" ECU
 SG_ Legacy m1 : 8|8@1+ (1,0) [0|255] "" ECU
 SG_ RangeValue : 8|8@1+ (1,0) [0|255] "" ECU
SG_MUL_VAL_ 600 RangeValue Mode 2-4, 7;`);
    const range = database.messages[0].signals.find(signal => signal.name === 'RangeValue')!;
    expect(range.multiplex).toEqual({ role: 'multiplexed', value: undefined, selector: 'Mode', ranges: [{ minimum: 2, maximum: 4 }, { minimum: 7, maximum: 7 }] });
    expect(decodeDbcMessage(database.messages[0], '03 2A').signals.map(item => item.signal.name)).toEqual(['Mode', 'RangeValue']);
    expect(decodeDbcMessage(database.messages[0], '01 2A').signals.map(item => item.signal.name)).toEqual(['Mode', 'Legacy']);
    expect(decodeDbcMessage(database.messages[0], '07 2A').signals.map(item => item.signal.name)).toEqual(['Mode', 'RangeValue']);
  });
  it('warns and safely ignores invalid SG_MUL_VAL_ evidence', () => {
    const database = parseDbc(`BO_ 601 BadRange: 1 ECU
 SG_ Mode M : 0|2@1+ (1,0) [0|3] "" ECU
 SG_ Value : 2|2@1+ (1,0) [0|3] "" ECU
SG_MUL_VAL_ 601 Value Mode 2-5;
SG_MUL_VAL_ 601 Missing Mode 1;`);
    expect(database.warnings).toEqual(expect.arrayContaining([expect.stringContaining('超出 selector'), expect.stringContaining('未找到消息或信号')]));
    expect(database.messages[0].signals.find(signal => signal.name === 'Value')?.multiplex).toBeUndefined();
  });
  it('rejects invalid databases and frame lengths', () => { expect(() => parseDbc('VERSION "1"')).toThrow('BO_'); expect(() => decodeDbcMessage(parseDbc(sample).messages[0], '00')).toThrow('需要 8 字节'); });
  it('parses candump hash, bracket, and CSV logs while isolating bad rows', () => {
    const result = parseCanLog(`(1710000000.125) can0 100#E803FF0000000000
1710000001.250 can1 100 [8] E8 03 00 00 00 00 00 00
bad row`);
    expect(result.frames).toHaveLength(2); expect(result.frames[0]).toMatchObject({ timestamp: 1710000000.125, channel: 'can0', id: 0x100, extended: false });
    expect(result.errors).toMatchObject([{ line: 3, message: '不支持的日志行格式' }]);
    const csv = parseCanLog('timestamp,channel,can_id,data\n1.5,CAN_A,0x100,E803000000000000');
    expect(csv.frames[0]).toMatchObject({ timestamp: 1.5, channel: 'CAN_A', id: 0x100 });
  });
  it('filters by time and CAN ID then batch decodes with evidence statistics', () => {
    const database = parseDbc(sample), parsed = parseCanLog(`(1.0) can0 100#E803FF0000000000
(2.0) can0 100#0000000000000000
(3.0) can0 123#0102
(4.0) can0 100#00`);
    const filtered = filterCanLogFrames(parsed.frames, { id: '100', startTime: 1.5, endTime: 4 });
    expect(filtered.map(item => item.line)).toEqual([2, 4]);
    const decoded = decodeCanLog(database, parsed.frames);
    expect(decoded).toMatchObject({ unmatched: 1, failed: 1, outOfRange: 1 });
    expect(decoded.rows).toHaveLength(4); expect(decoded.rows[0]).toMatchObject({ line: 1, message: 'Engine', signal: 'Speed', value: 100 });
  });
  it('uses an explicit reusable mapping for vendor CSV columns', () => {
    const mapping = { idColumn: 'Arbitration ID', dataColumn: 'Data Bytes', timestampColumn: 'Time(ms)', channelColumn: 'Bus', timestampMultiplier: 0.001 };
    expect(normalizeCanLogColumnMapping(mapping)).toEqual(mapping);
    const parsed = parseCanLog('Time(ms),Bus,Arbitration ID,Data Bytes\n1500,CAN_A,100,"E8 03 00 00 00 00 00 00"', mapping);
    expect(parsed.frames[0]).toMatchObject({ line: 2, timestamp: 1.5, channel: 'CAN_A', id: 0x100 });
    expect(() => parseCanLog('Wrong,Data Bytes\n100,E8', mapping)).toThrow('缺少 Arbitration ID');
    expect(normalizeCanLogColumnMapping({ ...mapping, timestampMultiplier: 0 })).toBeNull();
  });
  it('builds bounded signal series while preserving bucket extrema', () => {
    const rows: DecodedCanLogRow[] = Array.from({ length: 1000 }, (_, index) => ({ line: index + 1, timestamp: index / 10, channel: 'can0', id: 0x100, extended: false, message: 'Engine', signal: 'Speed', raw: index === 501 ? 9999 : index % 10, value: index === 501 ? 999.9 : index % 10, unit: 'km/h', inRange: index !== 501 }));
    const key = canSignalSeriesKey(rows[0]), series = buildCanSignalSeries(rows, key, 100);
    expect(series).toMatchObject({ message: 'Engine', signal: 'Speed', xSource: 'timestamp', originalPoints: 1000, downsampled: true, maximum: 999.9, outOfRangePoints: 1 });
    expect(series.outputPoints).toBeLessThanOrEqual(100);
    expect(series.points.some((point) => point.value === 999.9)).toBe(true);
    expect(canSignalSeriesCsv(series)).toContain('"999.9"');
  });
  it('falls back to source lines when timestamps are incomplete', () => {
    const row = (line: number, timestamp?: number): DecodedCanLogRow => ({ line, timestamp, channel: '', id: 1, extended: false, message: 'M', signal: 'S', raw: line, value: line, unit: '', inRange: true });
    expect(buildCanSignalSeries([row(2, 1), row(4)], 'M\0S')).toMatchObject({ xSource: 'source-line', points: [{ x: 2 }, { x: 4 }] });
  });
  it('enforces log size and declared DLC bounds', () => {
    expect(() => parseCanLog(`can0 100 [2] 01`)).not.toThrow();
    expect(parseCanLog(`can0 100 [2] 01`).errors[0].message).toContain('DLC 声明');
    expect(() => parseCanLog('x'.repeat(5 * 1024 * 1024 + 1))).toThrow('5 MiB');
  });
});

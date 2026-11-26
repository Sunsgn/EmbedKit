import { describe, expect, it } from 'vitest';
import { analyzeCanFrame, analyzeCanSchedule, canScheduleAnalysisCsv, parseCanScheduleCsv } from './can';

describe('classic CAN frame tool domain', () => {
  it('analyzes a standard data frame and bus occupancy', () => {
    expect(analyzeCanFrame('123', false, 'DE AD BE EF', 500000)).toMatchObject({
      id: 0x123,
      idHex: '0x123',
      extended: false,
      dlc: 4,
      baseBits: 79,
      worstCaseBits: 95,
      durationUs: 158,
      worstDurationUs: 190,
    });
  });

  it('accepts the largest extended identifier and eight data bytes', () => {
    const result = analyzeCanFrame('0x1FFFFFFF', true, '00 11 22 33 44 55 66 77');
    expect(result.idHex).toBe('0x1FFFFFFF');
    expect(result.dlc).toBe(8);
  });

  it('rejects identifiers and payloads outside classic CAN limits', () => {
    expect(() => analyzeCanFrame('800', false, '')).toThrow('0x7FF');
    expect(() => analyzeCanFrame('20000000', true, '')).toThrow('0x1FFFFFFF');
    expect(() => analyzeCanFrame('123', false, '00 01 02 03 04 05 06 07 08')).toThrow('8 字节');
  });

  it('rejects malformed data and invalid bit rates', () => {
    expect(() => analyzeCanFrame('XYZ', false, '')).toThrow('十六进制数');
    expect(() => analyzeCanFrame('123', false, 'GG')).toThrow('HEX 数据');
    expect(() => analyzeCanFrame('123', false, '', 0)).toThrow('大于 0');
  });

  it('parses a real periodic message CSV while isolating damaged rows', () => {
    const parsed = parseCanScheduleCsv(`name,id,format,dlc,period_ms
Control,0x100,standard,8,10
Broken,XYZ,standard,8,20
Status,18FF50E5,extended,4,100`);
    expect(parsed.messages).toHaveLength(2);
    expect(parsed.messages[1]).toMatchObject({ sourceLine: 4, extended: true, dlc: 4, periodMs: 100 });
    expect(parsed.diagnostics).toEqual([{ sourceLine: 3, message: 'CAN ID 必须是十六进制数' }]);
  });

  it('calculates average and synchronized-window demand from worst-case frame lengths', () => {
    const parsed = parseCanScheduleCsv(`name,id,format,dlc,period_ms
Fast,100,standard,8,10
Slow,101,standard,0,100`);
    const result = analyzeCanSchedule(parsed.messages, 500_000, 10);
    expect(result).toMatchObject({ messageCount: 2, bitRate: 500_000, windowMs: 10, risk: 'low' });
    expect(result.averageLoadPercent).toBeCloseTo(2.81, 2);
    expect(result.synchronizedWindowLoadPercent).toBeCloseTo(3.8, 1);
    expect(result.messages[0]).toMatchObject({ name: 'Fast', worstCaseBits: 135, windowReleases: 1 });
  });

  it('validates schedule limits and keeps export evidence portable', () => {
    expect(parseCanScheduleCsv('name,id,format,dlc,period_ms\nBad,100,fd,64,10').diagnostics[0].message).toContain('帧格式');
    const parsed = parseCanScheduleCsv('name,id,format,dlc,period_ms\n"Motor, left",100,std,8,10');
    const result = analyzeCanSchedule(parsed.messages, 500_000, 20);
    expect(canScheduleAnalysisCsv(result)).toContain('"Motor, left"');
    expect(() => analyzeCanSchedule(parsed.messages, 0)).toThrow('波特率');
    expect(() => analyzeCanSchedule(parsed.messages, 500_000, 0)).toThrow('窗口');
  });
});

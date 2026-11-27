import { describe, expect, it } from 'vitest';
import { analyzeCanFrame, analyzeCanSchedule, canScheduleAnalysisCsv, parseCanScheduleCsv } from './can';

describe('classic CAN frame tool domain', () => {
  it('analyzes standard and extended data frames with bounded inputs', () => {
    expect(analyzeCanFrame('123', false, 'DE AD BE EF', 500000)).toMatchObject({ id: 0x123, idHex: '0x123', dlc: 4, baseBits: 79, worstCaseBits: 95, durationUs: 158, worstDurationUs: 190 });
    expect(analyzeCanFrame('0x1FFFFFFF', true, '00 11 22 33 44 55 66 77').idHex).toBe('0x1FFFFFFF');
    expect(() => analyzeCanFrame('800', false, '')).toThrow('0x7FF');
    expect(() => analyzeCanFrame('123', false, '00 01 02 03 04 05 06 07 08')).toThrow('8 字节');
  });

  it('parses legacy five-column and deadline/jitter CSV while isolating bad rows', () => {
    const parsed = parseCanScheduleCsv(`name,id,format,dlc,period_ms,deadline_ms,jitter_ms
Control,0x100,standard,8,10,5,0.2
Broken,XYZ,standard,8,20,20,0
Status,18FF50E5,extended,4,100,,`);
    expect(parsed.messages).toHaveLength(2);
    expect(parsed.messages[0]).toMatchObject({ deadlineMs: 5, jitterMs: 0.2, deadlineExplicit: true });
    expect(parsed.messages[1]).toMatchObject({ deadlineMs: 100, jitterMs: 0, deadlineExplicit: false });
    expect(parsed.diagnostics).toEqual([{ sourceLine: 3, message: 'CAN ID 必须是十六进制数' }]);
    expect(parseCanScheduleCsv('name,id,format,dlc,period_ms\nLegacy,100,std,8,10').messages[0]).toMatchObject({ deadlineMs: 10, deadlineExplicit: false });
  });

  it('calculates non-preemptive blocking and fixed-priority response time', () => {
    const parsed = parseCanScheduleCsv(`name,id,format,dlc,period_ms,deadline_ms,jitter_ms
High,100,std,8,10,1,0
Low,200,std,8,20,0.5,0`);
    const result = analyzeCanSchedule(parsed.messages, 500_000, 10);
    expect(result).toMatchObject({ version: 2, schedulableCount: 1, missedDeadlineCount: 1 });
    expect(result.messages[0]).toMatchObject({ name: 'High', priority: 1, transmissionTimeUs: 270, blockingTimeUs: 270, responseTimeUs: 540, worstLatencyUs: 540, schedulable: true });
    expect(result.messages[1]).toMatchObject({ name: 'Low', priority: 2, blockingTimeUs: 0, interferenceTimeUs: 270, responseTimeUs: 540, schedulable: false });
  });

  it('orders standard ahead of extended frames sharing the 11-bit prefix', () => {
    const extendedId = (0x123 * 2 ** 18).toString(16);
    const result = analyzeCanSchedule(parseCanScheduleCsv(`name,id,format,dlc,period_ms
Extended,${extendedId},ext,0,100
Standard,123,std,0,100`).messages, 500_000);
    expect(result.messages.map((item) => item.name)).toEqual(['Standard', 'Extended']);
  });

  it('rejects ambiguous duplicate arbitration identities and invalid limits', () => {
    const duplicate = parseCanScheduleCsv('name,id,format,dlc,period_ms\nA,100,std,1,10\nB,100,std,2,20');
    expect(() => analyzeCanSchedule(duplicate.messages, 500_000)).toThrow('相同仲裁 ID');
    expect(parseCanScheduleCsv('name,id,format,dlc,period_ms\nBad,100,fd,64,10').diagnostics[0].message).toContain('帧格式');
    expect(() => analyzeCanSchedule(parseCanScheduleCsv('name,id,format,dlc,period_ms\nA,100,std,1,10').messages, 0)).toThrow('波特率');
  });

  it('exports response-time evidence and deadline provenance', () => {
    const result = analyzeCanSchedule(parseCanScheduleCsv('name,id,format,dlc,period_ms\n"Motor, left",100,std,8,10').messages, 500_000, 20);
    const csv = canScheduleAnalysisCsv(result);
    expect(csv).toContain('"Motor, left"');
    expect(csv).toContain('"period-default"');
    expect(csv).toContain('response_us');
  });
});

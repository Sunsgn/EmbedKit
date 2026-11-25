import { describe, expect, it } from 'vitest';
import { appendCrc, calculateCrcBatch, calculateCrcRange, calculateCrcSummary, crcBatchCsv, crcBatchMarkdown, CRC_PRESETS, generateCrcC, processCrcBatch, verifyTrailingCrc } from './crc';

describe('CRC tool domain', () => {
  it('matches the standard 123456789 check vectors', () => {
    expect(calculateCrcSummary('123456789', 'text')).toMatchObject({ length: '9', crc16: '0x4B37', wire: '37 4B', crc32: '0xCBF43926' });
  });

  it('parses HEX input and reports reversed byte order', () => {
    expect(calculateCrcSummary('01 02 A0', 'hex').reverse).toBe('A0 02 01');
    expect(() => calculateCrcSummary('01 ZZ', 'hex')).toThrow();
  });

  it('supports catalogue-style CRC parameters and explicit byte ranges', () => {
    expect(calculateCrcRange('123456789', 'text', CRC_PRESETS['crc16-modbus']).hex).toBe('0x4B37');
    expect(calculateCrcRange('123456789', 'text', CRC_PRESETS['crc16-ccitt-false']).hex).toBe('0x29B1');
    expect(calculateCrcRange('AA 31 32 33 34 35 36 37 38 39 FF', 'hex', CRC_PRESETS['crc32-iso-hdlc'], 1, 10).hex).toBe('0xCBF43926');
  });

  it('isolates invalid rows in batch mode and limits unsafe ranges', () => {
    const rows = calculateCrcBatch('01 03\ninvalid\n12 34', 'hex', CRC_PRESETS['crc16-modbus']);
    expect(rows.map(row => Boolean(row.result))).toEqual([true, false, true]);
    expect(() => calculateCrcRange('01 02', 'hex', CRC_PRESETS['crc16-modbus'], 0, 3)).toThrow(/校验范围/);
  });

  it('generates portable C with traceable model parameters', () => {
    const code = generateCrcC(CRC_PRESETS['crc16-modbus']);
    expect(code).toContain('CRC-16/MODBUS');
    expect(code).toContain('0xA001u');
  });

  it('appends and verifies complete frames with explicit wire order', () => {
    const appended = appendCrc('01 03 00 00 00 02', 'hex', CRC_PRESETS['crc16-modbus'], 'little');
    expect(appended.frameHex).toBe('01 03 00 00 00 02 C4 0B');
    expect(verifyTrailingCrc(appended.frameHex, CRC_PRESETS['crc16-modbus'], 'little')).toMatchObject({ valid: true, expectedHex: 'C4 0B', actualHex: 'C4 0B' });
    expect(verifyTrailingCrc('01 03 00 00 00 02 C4 0A', CRC_PRESETS['crc16-modbus'], 'little').valid).toBe(false);
  });

  it('exports isolated batch results as CSV and Markdown', () => {
    const rows = processCrcBatch('01 03 00 00 00 02 C4 0B\n01 GG', 'hex', CRC_PRESETS['crc16-modbus'], 'verify', 'little');
    expect(rows.map(row => row.verification?.valid ?? false)).toEqual([true, false]);
    expect(crcBatchCsv(rows)).toContain('"valid"');
    expect(crcBatchMarkdown(rows, CRC_PRESETS['crc16-modbus'], 'verify', 'little')).toContain('失败：1');
  });
});

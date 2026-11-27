import { describe, expect, it } from 'vitest';
import { appendCrc, calculateCrcBatch, calculateCrcRange, calculateCrcSummary, crcBatchCsv, crcBatchMarkdown, CRC_PRESETS, generateCrcC, parseCrcParameterText, processCrcBatch, verifyCrcCatalogueVectors, verifyTrailingCrc } from './crc';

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

  it('extracts explicitly labelled CRC parameters with original line evidence', () => {
    const candidate = parseCrcParameterText(`Name: CRC-16/MODBUS
Width = 16
Poly = 0x8005
Init = FFFF
RefIn = true
RefOut = true
XorOut = 0000`);
    expect(candidate.parameters).toEqual(CRC_PRESETS['crc16-modbus']);
    expect(candidate.evidence).toEqual(expect.arrayContaining([{ field: 'polynomial', line: 3, text: 'Poly = 0x8005' }]));
    expect(candidate.unknowns).toEqual([]);
  });

  it('extracts and deterministically verifies catalogue check and residue vectors', () => {
    const candidate = parseCrcParameterText(`Name: CRC-16/MODBUS
Width: 16
Poly: 8005
Init: FFFF
RefIn: true
RefOut: true
XorOut: 0000
Check: 4B37
Residue: 0000`);
    expect(candidate).toMatchObject({ check: 0x4b37, residue: 0, evidence: expect.arrayContaining([{ field: 'check', line: 8, text: 'Check: 4B37' }]) });
    expect(verifyCrcCatalogueVectors(candidate.parameters as typeof CRC_PRESETS['crc16-modbus'], candidate.check, candidate.residue)).toMatchObject({ verified: true, check: { valid: true }, residue: { valid: true } });
    expect(verifyCrcCatalogueVectors(CRC_PRESETS['crc32-iso-hdlc'], 0xcbf43926, 0xdebb20e3).verified).toBe(true);
    expect(verifyCrcCatalogueVectors(CRC_PRESETS['crc16-modbus'], 0x1234, 0).verified).toBe(false);
    expect(() => verifyCrcCatalogueVectors(CRC_PRESETS['crc16-modbus'], undefined, 0)).toThrow('必须明确声明 check');
  });

  it('retains missing CRC parameters as unknown instead of guessing', () => {
    const candidate = parseCrcParameterText('Width=16\nPoly=1021');
    expect(candidate.parameters).toMatchObject({ width: 16, polynomial: 0x1021 });
    expect(candidate.unknowns).toEqual(expect.arrayContaining(['未找到 initial', '未找到 reflectInput', '未找到 reflectOutput', '未找到 xorOutput']));
    expect(() => parseCrcParameterText('Width=16\nWidth=32')).toThrow('重复声明');
  });
});

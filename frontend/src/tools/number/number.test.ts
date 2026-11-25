import { describe, expect, it } from 'vitest';
import { analyzeBitfield, byteOrderCsv, byteOrderMarkdown, conversionCsv, conversionMarkdown, convertInteger, convertIntegerBatch, transformByteOrder, transformByteOrderBatch } from './number';

describe('integer conversion tool domain', () => {
  it('converts integers larger than the JavaScript safe integer range', () => {
    expect(convertInteger('FFFFFFFFFFFFFFFF', 16)).toEqual({
      decimal: '18446744073709551615',
      hex: '0xFFFFFFFFFFFFFFFF',
      binary: `0b${'1'.repeat(64)}`,
      octal: '0o1777777777777777777777',
    });
  });

  it('preserves the sign in every representation', () => {
    expect(convertInteger('-255', 10)).toEqual({
      decimal: '-255',
      hex: '-0xFF',
      binary: '-0b11111111',
      octal: '-0o377',
    });
  });

  it('accepts matching prefixes and digit separators', () => {
    expect(convertInteger('0xFF', 16).decimal).toBe('255');
    expect(convertInteger('1111_0000', 2).hex).toBe('0xF0');
  });

  it('rejects empty, mismatched and invalid input', () => {
    expect(() => convertInteger('  ', 10)).toThrow('请输入数值');
    expect(() => convertInteger('0xFF', 10)).toThrow('输入与当前进制不匹配');
    expect(() => convertInteger('0b10', 10)).toThrow('输入与当前进制不匹配');
    expect(() => convertInteger('12G4', 16)).toThrow('输入与当前进制不匹配');
  });

  it('extracts and modifies bounded bit fields', () => {
    expect(analyzeBitfield('0xA5', 16, 8, 5, 2)).toMatchObject({ valueHex: '0xA5', maskHex: '0x3C', extractedDecimal: '9', setHex: '0xBD', clearHex: '0x81', toggleHex: '0x99' });
    expect(() => analyzeBitfield('0x100', 16, 8, 7, 0)).toThrow(/超出 8 位/);
    expect(() => analyzeBitfield('-1', 10, 8, 7, 0)).toThrow(/非负/);
  });

  it('performs common 16-bit and 32-bit byte-order transforms', () => {
    expect(transformByteOrder('11 22 33 44', 'swap-bytes-16').outputHex).toBe('22 11 44 33');
    expect(transformByteOrder('11 22 33 44', 'swap-words-32').outputHex).toBe('33 44 11 22');
    expect(transformByteOrder('11 22 33 44', 'reverse-32').outputHex).toBe('44 33 22 11');
    expect(() => transformByteOrder('11 22 33', 'reverse-32')).toThrow(/4 的倍数/);
  });

  it('isolates batch errors and exports deterministic reports', () => {
    const rows = convertIntegerBatch('255\nbad\n16', 10);
    expect(rows.map(row => Boolean(row.result))).toEqual([true, false, true]);
    expect(conversionCsv(rows)).toContain('"0xFF"');
    expect(conversionMarkdown(rows, 10)).toContain('错误：1');
    expect(transformByteOrderBatch('11 22 33 44\n11', 'reverse-32').map(row => Boolean(row.result))).toEqual([true, false]);
    const byteRows = transformByteOrderBatch('11 22 33 44\n11', 'reverse-32');
    expect(byteOrderCsv(byteRows)).toContain('"44 33 22 11"');
    expect(byteOrderMarkdown(byteRows, 'reverse-32')).toContain('错误：1');
  });
});

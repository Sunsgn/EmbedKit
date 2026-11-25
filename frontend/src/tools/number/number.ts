import { formatHex, parseHexBytes } from '../../utils/embeddedTools';

export type IntegerRadix = 2 | 8 | 10 | 16;
export type ByteOrderOperation = 'identity' | 'swap-bytes-16' | 'swap-words-32' | 'reverse-32';

export interface IntegerConversion {
  decimal: string;
  hex: string;
  binary: string;
  octal: string;
}

function formatSigned(value: bigint, prefix: string, radix: number, uppercase = false) {
  const magnitude = value < 0n ? -value : value;
  const digits = magnitude.toString(radix);
  return `${value < 0n ? '-' : ''}${prefix}${uppercase ? digits.toUpperCase() : digits}`;
}

export function parseInteger(value: string, radix: IntegerRadix): bigint {
  const input = value.trim().replaceAll('_', '');
  if (!input) throw new Error('请输入数值');
  const negative = input.startsWith('-');
  const unsigned = negative ? input.slice(1) : input;
  const prefix = unsigned.match(/^0([xob])/i)?.[1]?.toLowerCase();
  const prefixRadix = prefix ? { x: 16, o: 8, b: 2 }[prefix] : undefined;
  if (prefixRadix !== undefined && prefixRadix !== radix) throw new Error('输入与当前进制不匹配');
  const clean = prefixRadix === undefined ? unsigned : unsigned.slice(2);
  if (!clean || ![...clean].every(char => Number.parseInt(char, radix).toString(radix).toLowerCase() === char.toLowerCase())) throw new Error('输入与当前进制不匹配');
  let result = 0n;
  for (const char of clean.toLowerCase()) result = result * BigInt(radix) + BigInt(Number.parseInt(char, radix));
  return negative ? -result : result;
}

export function convertInteger(value: string, radix: IntegerRadix): IntegerConversion {
  const number = parseInteger(value, radix);
  return {
    decimal: number.toString(10),
    hex: formatSigned(number, '0x', 16, true),
    binary: formatSigned(number, '0b', 2),
    octal: formatSigned(number, '0o', 8),
  };
}

export function convertIntegerBatch(source: string, radix: IntegerRadix) {
  const rows = source.split(/\r?\n/).map((input, index) => ({ input: input.trim(), line: index + 1 })).filter(row => row.input);
  if (rows.length > 500) throw new Error('批量模式最多处理 500 行');
  return rows.map(row => { try { return { ...row, result: convertInteger(row.input, radix), error: '' }; } catch (reason) { return { ...row, result: null, error: reason instanceof Error ? reason.message : String(reason) }; } });
}

export function analyzeBitfield(value: string, radix: IntegerRadix, width: 8 | 16 | 32 | 64, msb: number, lsb: number) {
  const parsed = parseInteger(value, radix);
  if (parsed < 0n) throw new Error('位域分析只接受非负整数');
  const limit = 1n << BigInt(width);
  if (parsed >= limit) throw new Error(`输入超出 ${width} 位无符号整数范围`);
  if (!Number.isInteger(msb) || !Number.isInteger(lsb) || lsb < 0 || msb < lsb || msb >= width) throw new Error(`位域范围必须满足 0 ≤ LSB ≤ MSB < ${width}`);
  const fieldWidth = msb - lsb + 1, fieldMask = ((1n << BigInt(fieldWidth)) - 1n) << BigInt(lsb), fullMask = limit - 1n;
  const digits = width / 4, hex = (input: bigint) => `0x${input.toString(16).toUpperCase().padStart(digits, '0')}`;
  return {
    width,
    binary: parsed.toString(2).padStart(width, '0'),
    valueHex: hex(parsed),
    maskHex: hex(fieldMask),
    extractedDecimal: ((parsed & fieldMask) >> BigInt(lsb)).toString(10),
    extractedHex: hex((parsed & fieldMask) >> BigInt(lsb)),
    setHex: hex((parsed | fieldMask) & fullMask),
    clearHex: hex(parsed & (fullMask ^ fieldMask)),
    toggleHex: hex((parsed ^ fieldMask) & fullMask),
  };
}

export function transformByteOrder(value: string, operation: ByteOrderOperation) {
  const source = parseHexBytes(value);
  const groupSize = operation === 'swap-bytes-16' ? 2 : operation === 'identity' ? 1 : 4;
  if (!source.length) throw new Error('请输入 HEX 字节');
  if (source.length % groupSize !== 0) throw new Error(`${operation === 'swap-bytes-16' ? '16' : '32'} 位字节序转换要求字节数是 ${groupSize} 的倍数，实际 ${source.length} 字节`);
  const output = new Uint8Array(source.length);
  for (let offset = 0; offset < source.length; offset += groupSize) {
    const group = source.slice(offset, offset + groupSize);
    const reordered = operation === 'swap-bytes-16' ? [group[1], group[0]] : operation === 'swap-words-32' ? [group[2], group[3], group[0], group[1]] : operation === 'reverse-32' ? [group[3], group[2], group[1], group[0]] : [...group];
    output.set(reordered, offset);
  }
  return { inputHex: formatHex(source), outputHex: formatHex(output), bytes: source.length, groups: source.length / groupSize };
}

export function transformByteOrderBatch(source: string, operation: ByteOrderOperation) {
  const rows = source.split(/\r?\n/).map((input, index) => ({ input: input.trim(), line: index + 1 })).filter(row => row.input);
  if (rows.length > 500) throw new Error('批量模式最多处理 500 行');
  return rows.map(row => { try { return { ...row, result: transformByteOrder(row.input, operation), error: '' }; } catch (reason) { return { ...row, result: null, error: reason instanceof Error ? reason.message : String(reason) }; } });
}

export function conversionCsv(rows: ReturnType<typeof convertIntegerBatch>) {
  const cell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
  return ['Line,Input,Status,Decimal,Hex,Binary,Octal,Error', ...rows.map(row => [row.line, row.input, row.error ? 'error' : 'ok', row.result?.decimal, row.result?.hex, row.result?.binary, row.result?.octal, row.error].map(cell).join(','))].join('\r\n');
}

export function conversionMarkdown(rows: ReturnType<typeof convertIntegerBatch>, radix: IntegerRadix) {
  return `# 批量进制转换\n\n- 输入进制：${radix}\n- 总行数：${rows.length}\n- 错误：${rows.filter(row => row.error).length}\n\n| 行 | 状态 | DEC | HEX | 输入/错误 |\n| ---: | --- | ---: | --- | --- |\n${rows.map(row => `| ${row.line} | ${row.error ? '错误' : '正常'} | ${row.result?.decimal ?? '—'} | ${row.result?.hex ?? '—'} | ${(row.error || row.input).replaceAll('|', '\\|')} |`).join('\n')}\n`;
}

export function byteOrderCsv(rows: ReturnType<typeof transformByteOrderBatch>) {
  const cell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
  return ['Line,Input,Status,Output,Bytes,Groups,Error', ...rows.map(row => [row.line, row.input, row.error ? 'error' : 'ok', row.result?.outputHex, row.result?.bytes, row.result?.groups, row.error].map(cell).join(','))].join('\r\n');
}

export function byteOrderMarkdown(rows: ReturnType<typeof transformByteOrderBatch>, operation: ByteOrderOperation) {
  return `# 批量字节序转换\n\n- 操作：${operation}\n- 总行数：${rows.length}\n- 错误：${rows.filter(row => row.error).length}\n\n| 行 | 状态 | 输入 | 输出/错误 |\n| ---: | --- | --- | --- |\n${rows.map(row => `| ${row.line} | ${row.error ? '错误' : '正常'} | ${row.input.replaceAll('|', '\\|')} | ${(row.error || row.result?.outputHex || '—').replaceAll('|', '\\|')} |`).join('\n')}\n`;
}

export interface NumberToolPreset { radix: IntegerRadix; width: 8 | 16 | 32 | 64; msb: number; lsb: number; byteOrder: ByteOrderOperation }
export function normalizeNumberToolPreset(value: unknown): NumberToolPreset | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Partial<NumberToolPreset>;
  if (![2, 8, 10, 16].includes(Number(item.radix)) || ![8, 16, 32, 64].includes(Number(item.width)) || !Number.isInteger(item.msb) || !Number.isInteger(item.lsb) || !['identity', 'swap-bytes-16', 'swap-words-32', 'reverse-32'].includes(String(item.byteOrder))) return null;
  if (item.lsb! < 0 || item.msb! < item.lsb! || item.msb! >= item.width!) return null;
  return item as NumberToolPreset;
}

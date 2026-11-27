import { crc16Modbus, crc32, formatHex, parseHexBytes, swapEndian } from '../../utils/embeddedTools';

export type CrcInputMode = 'hex' | 'text';
export type CrcByteOrder = 'big' | 'little';
export type CrcOperation = 'calculate' | 'append' | 'verify';

export interface CrcParameters {
  name: string;
  width: number;
  polynomial: number;
  initial: number;
  reflectInput: boolean;
  reflectOutput: boolean;
  xorOutput: number;
}

export interface CrcParameterTextCandidate {
  parameters: Partial<CrcParameters>;
  check?: number;
  residue?: number;
  evidence: Array<{ field: keyof CrcParameters | 'check' | 'residue'; line: number; text: string }>;
  unknowns: string[];
}

export const CRC_PARAMETER_TEXT_MAX_CHARS = 64 * 1024;

export const CRC_PRESETS: Record<string, CrcParameters> = {
  'crc16-modbus': { name: 'CRC-16/MODBUS', width: 16, polynomial: 0x8005, initial: 0xffff, reflectInput: true, reflectOutput: true, xorOutput: 0 },
  'crc16-ccitt-false': { name: 'CRC-16/CCITT-FALSE', width: 16, polynomial: 0x1021, initial: 0xffff, reflectInput: false, reflectOutput: false, xorOutput: 0 },
  'crc32-iso-hdlc': { name: 'CRC-32/ISO-HDLC', width: 32, polynomial: 0x04c11db7, initial: 0xffffffff, reflectInput: true, reflectOutput: true, xorOutput: 0xffffffff },
};

export function normalizeCrcParameters(value: unknown): CrcParameters | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Partial<CrcParameters>;
  if (typeof item.name !== 'string' || !item.name.trim() || typeof item.width !== 'number' || typeof item.polynomial !== 'number' || typeof item.initial !== 'number' || typeof item.reflectInput !== 'boolean' || typeof item.reflectOutput !== 'boolean' || typeof item.xorOutput !== 'number') return null;
  const normalized = { name: item.name.trim().slice(0, 80), width: item.width, polynomial: item.polynomial, initial: item.initial, reflectInput: item.reflectInput, reflectOutput: item.reflectOutput, xorOutput: item.xorOutput };
  try { calculateParameterizedCrc(new Uint8Array(), normalized); return normalized; } catch { return null; }
}

const widthMask = (width: number) => width === 32 ? 0xffffffff : 2 ** width - 1;
function reflect(value: number, width: number) {
  let result = 0;
  for (let bit = 0; bit < width; bit += 1) { result = result * 2 + (value & 1); value = Math.floor(value / 2); }
  return result >>> 0;
}

export function parseCrcParameter(value: string, label: string) {
  const normalized = value.trim().replace(/^0x/i, '');
  if (!/^[0-9a-f]+$/i.test(normalized)) throw new Error(`${label}必须是十六进制整数`);
  const parsed = Number.parseInt(normalized, 16);
  if (!Number.isSafeInteger(parsed)) throw new Error(`${label}超出有效范围`);
  return parsed;
}

function textBoolean(value: string, label: string) {
  const normalized = value.trim().toLowerCase();
  if (['true', 'yes', '1', 'reflected', '是', '反射'].includes(normalized)) return true;
  if (['false', 'no', '0', 'normal', 'direct', '否', '不反射'].includes(normalized)) return false;
  throw new Error(`${label} 必须明确为 true/false、yes/no 或 1/0`);
}

/** Extracts only explicitly labelled catalogue parameters; missing values remain unknown. */
export function parseCrcParameterText(source: string): CrcParameterTextCandidate {
  if (source.length > CRC_PARAMETER_TEXT_MAX_CHARS) throw new Error('CRC 参数文本超过 64 KiB 上限');
  if (!source.trim()) throw new Error('CRC 参数文本为空');
  const parameters: Partial<CrcParameters> = {}, evidence: CrcParameterTextCandidate['evidence'] = [], lines = source.split(/\r?\n/);
  let check: number | undefined, residue: number | undefined;
  const rules: Array<{ field: keyof CrcParameters; pattern: RegExp; parse: (value: string) => string | number | boolean }> = [
    { field: 'name', pattern: /^\s*(?:name|model|模型|名称)\s*[:=]\s*(.+?)\s*$/i, parse: value => value.trim().slice(0, 80) },
    { field: 'width', pattern: /^\s*(?:width|位宽)\s*[:=]\s*(\d+)\s*$/i, parse: value => Number(value) },
    { field: 'polynomial', pattern: /^\s*(?:poly(?:nomial)?|多项式)\s*[:=]\s*(0x[\da-f]+|[\da-f]+)\s*$/i, parse: value => parseCrcParameter(value, '多项式') },
    { field: 'initial', pattern: /^\s*(?:init(?:ial)?|初始值)\s*[:=]\s*(0x[\da-f]+|[\da-f]+)\s*$/i, parse: value => parseCrcParameter(value, '初始值') },
    { field: 'reflectInput', pattern: /^\s*(?:refin|reflect\s*input|输入反射)\s*[:=]\s*(.+?)\s*$/i, parse: value => textBoolean(value, 'RefIn') },
    { field: 'reflectOutput', pattern: /^\s*(?:refout|reflect\s*output|输出反射)\s*[:=]\s*(.+?)\s*$/i, parse: value => textBoolean(value, 'RefOut') },
    { field: 'xorOutput', pattern: /^\s*(?:xorout|xor\s*output|结果异或)\s*[:=]\s*(0x[\da-f]+|[\da-f]+)\s*$/i, parse: value => parseCrcParameter(value, '结果异或') },
  ];
  lines.forEach((text, index) => {
    const vector = text.match(/^\s*(check|residue|校验向量|余数)\s*[:=]\s*(0x[\da-f]+|[\da-f]+)\s*$/i);
    if (vector) {
      const field = /residue|余数/i.test(vector[1]) ? 'residue' : 'check';
      if (field === 'check' ? check !== undefined : residue !== undefined) throw new Error(`第 ${index + 1} 行重复声明 ${field}`);
      const parsed = parseCrcParameter(vector[2], field);
      if (field === 'check') check = parsed;
      else residue = parsed;
      evidence.push({ field, line: index + 1, text: text.trim().slice(0, 300) });
      return;
    }
    for (const rule of rules) {
      const match = text.match(rule.pattern);
      if (!match) continue;
      if (parameters[rule.field] !== undefined) throw new Error(`第 ${index + 1} 行重复声明 ${rule.field}`);
      Object.assign(parameters, { [rule.field]: rule.parse(match[1]) }); evidence.push({ field: rule.field, line: index + 1, text: text.trim().slice(0, 300) }); break;
    }
  });
  const required: Array<keyof CrcParameters> = ['width', 'polynomial', 'initial', 'reflectInput', 'reflectOutput', 'xorOutput'], unknowns = required.filter(field => parameters[field] === undefined).map(field => `未找到 ${field}`);
  if (!parameters.name) parameters.name = '导入的 CRC 参数候选';
  if (!unknowns.length && !normalizeCrcParameters(parameters)) throw new Error('提取出的 CRC 参数超出声明位宽或范围无效');
  return { parameters, check, residue, evidence, unknowns };
}

export function calculateParameterizedCrc(bytes: Uint8Array, parameters: CrcParameters): number {
  const { width } = parameters;
  if (!Number.isInteger(width) || width < 8 || width > 32) throw new Error('CRC 位宽必须是 8 到 32');
  const mask = widthMask(width);
  if ([parameters.polynomial, parameters.initial, parameters.xorOutput].some(value => !Number.isInteger(value) || value < 0 || value > mask)) throw new Error(`CRC 参数必须位于 0 到 0x${mask.toString(16).toUpperCase()}`);
  let crc = parameters.initial >>> 0;
  if (parameters.reflectInput) {
    const reflectedPolynomial = reflect(parameters.polynomial, width);
    for (const byte of bytes) { crc = (crc ^ byte) >>> 0; for (let bit = 0; bit < 8; bit += 1) crc = ((crc & 1) ? (crc >>> 1) ^ reflectedPolynomial : crc >>> 1) >>> 0; }
  } else {
    const topBit = 2 ** (width - 1);
    for (const byte of bytes) { crc = (crc ^ byte * 2 ** (width - 8)) >>> 0; for (let bit = 0; bit < 8; bit += 1) crc = ((crc & topBit) ? crc * 2 ^ parameters.polynomial : crc * 2) >>> 0 & mask; }
  }
  if (parameters.reflectOutput !== parameters.reflectInput) crc = reflect(crc, width);
  const result = (crc ^ parameters.xorOutput) >>> 0;
  return width === 32 ? result : result & mask;
}

function inputBytes(value: string, mode: CrcInputMode) { return mode === 'hex' ? parseHexBytes(value) : new TextEncoder().encode(value); }
function resultBytes(result: number, width: number, order: CrcByteOrder) {
  const length = Math.ceil(width / 8), bytes = Uint8Array.from({ length }, (_, index) => result >>> ((length - index - 1) * 8) & 0xff);
  return order === 'little' ? Uint8Array.from(bytes).reverse() : bytes;
}

export function verifyCrcCatalogueVectors(parameters: CrcParameters, check?: number, residue?: number) {
  const mask = widthMask(parameters.width), message = new TextEncoder().encode('123456789');
  const actualCheck = calculateParameterizedCrc(message, parameters);
  const checkResult = check === undefined ? null : { expected: check, actual: actualCheck, valid: check === actualCheck };
  let residueResult: { expected: number; actual: number; valid: boolean } | null = null;
  if (residue !== undefined) {
    if (check === undefined) throw new Error('验证 residue 前必须明确声明 check 向量');
    const order: CrcByteOrder = parameters.reflectOutput ? 'little' : 'big';
    const codeword = Uint8Array.from([...message, ...resultBytes(actualCheck, parameters.width, order)]);
    const residueValue = (calculateParameterizedCrc(codeword, parameters) ^ parameters.xorOutput) >>> 0;
    const actualResidue = parameters.width === 32 ? residueValue : residueValue & mask;
    residueResult = { expected: residue, actual: actualResidue, valid: residue === actualResidue };
  }
  return { vector: '123456789', check: checkResult, residue: residueResult, verified: Boolean(checkResult?.valid && (!residueResult || residueResult.valid)) };
}
export function calculateCrcRange(value: string, mode: CrcInputMode, parameters: CrcParameters, start = 0, end?: number) {
  const allBytes = inputBytes(value, mode);
  const last = end === undefined ? allBytes.length : end;
  if (!Number.isInteger(start) || !Number.isInteger(last) || start < 0 || last < start || last > allBytes.length) throw new Error(`校验范围必须在 0 到 ${allBytes.length} 字节内，结束偏移不包含在内`);
  const bytes = allBytes.slice(start, last), result = calculateParameterizedCrc(bytes, parameters), digits = Math.ceil(parameters.width / 4);
  const hex = result.toString(16).padStart(digits, '0').toUpperCase(), resultBytes = Uint8Array.from({ length: Math.ceil(parameters.width / 8) }, (_, index) => result >>> ((Math.ceil(parameters.width / 8) - index - 1) * 8) & 0xff);
  return { totalLength: allBytes.length, checkedLength: bytes.length, start, end: last, result, hex: `0x${hex}`, wireBigEndian: formatHex(resultBytes), wireLittleEndian: formatHex(Uint8Array.from(resultBytes).reverse()) };
}

export function appendCrc(value: string, mode: CrcInputMode, parameters: CrcParameters, order: CrcByteOrder, start = 0, end?: number) {
  const source = inputBytes(value, mode), calculated = calculateCrcRange(value, mode, parameters, start, end);
  const checksum = resultBytes(calculated.result, parameters.width, order);
  return { ...calculated, checksumHex: formatHex(checksum), frameHex: formatHex(Uint8Array.from([...source, ...checksum])) };
}

export function verifyTrailingCrc(value: string, parameters: CrcParameters, order: CrcByteOrder, start = 0) {
  const source = inputBytes(value, 'hex'), checksumLength = Math.ceil(parameters.width / 8);
  if (source.length <= checksumLength) throw new Error(`整帧至少需要 1 字节数据和 ${checksumLength} 字节 CRC`);
  const checksumOffset = source.length - checksumLength;
  if (!Number.isInteger(start) || start < 0 || start >= checksumOffset) throw new Error(`校验起始偏移必须在 0 到 ${checksumOffset - 1} 之间`);
  const calculated = calculateParameterizedCrc(source.slice(start, checksumOffset), parameters);
  const expected = resultBytes(calculated, parameters.width, order), actual = source.slice(checksumOffset);
  return { valid: formatHex(expected) === formatHex(actual), start, end: checksumOffset, totalLength: source.length, checkedLength: checksumOffset - start, expectedHex: formatHex(expected), actualHex: formatHex(actual), dataHex: formatHex(source.slice(0, checksumOffset)), frameHex: formatHex(source) };
}

export function calculateCrcBatch(source: string, mode: CrcInputMode, parameters: CrcParameters) {
  const rows = source.split(/\r?\n/).map((value, index) => ({ value: value.trim(), line: index + 1 })).filter(row => row.value);
  if (rows.length > 500) throw new Error('批量模式最多处理 500 帧');
  return rows.map(row => { try { return { line: row.line, input: row.value, result: calculateCrcRange(row.value, mode, parameters), error: '' }; } catch (reason) { return { line: row.line, input: row.value, result: null, error: reason instanceof Error ? reason.message : String(reason) }; } });
}

export function processCrcBatch(source: string, mode: CrcInputMode, parameters: CrcParameters, operation: CrcOperation, order: CrcByteOrder) {
  const rows = source.split(/\r?\n/).map((value, index) => ({ value: value.trim(), line: index + 1 })).filter(row => row.value);
  if (rows.length > 500) throw new Error('批量模式最多处理 500 帧');
  return rows.map(row => {
    try {
      if (operation === 'append') return { line: row.line, input: row.value, result: appendCrc(row.value, mode, parameters, order), verification: null, error: '' };
      if (operation === 'verify') {
        if (mode !== 'hex') throw new Error('整帧验证只支持 HEX 字节输入');
        return { line: row.line, input: row.value, result: null, verification: verifyTrailingCrc(row.value, parameters, order), error: '' };
      }
      return { line: row.line, input: row.value, result: calculateCrcRange(row.value, mode, parameters), verification: null, error: '' };
    } catch (reason) { return { line: row.line, input: row.value, result: null, verification: null, error: reason instanceof Error ? reason.message : String(reason) }; }
  });
}

export function crcBatchCsv(rows: ReturnType<typeof processCrcBatch>) {
  const cell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
  return ['Line,Input,Status,Result,Frame,Expected,Actual,Error', ...rows.map(row => {
    const frameHex = row.result && 'frameHex' in row.result && typeof row.result.frameHex === 'string' ? row.result.frameHex : row.verification?.frameHex ?? '';
    return [row.line, row.input, row.error ? 'error' : row.verification ? row.verification.valid ? 'valid' : 'invalid' : 'ok', row.result?.hex ?? '', frameHex, row.verification?.expectedHex ?? '', row.verification?.actualHex ?? '', row.error].map(cell).join(',');
  })].join('\r\n');
}

export function crcBatchMarkdown(rows: ReturnType<typeof processCrcBatch>, parameters: CrcParameters, operation: CrcOperation, order: CrcByteOrder) {
  const summary = { ok: rows.filter(row => !row.error && (!row.verification || row.verification.valid)).length, failed: rows.filter(row => row.error || row.verification && !row.verification.valid).length };
  return `# CRC 批量结果\n\n- 模型：${parameters.name}\n- 操作：${operation}\n- CRC 线序：${order === 'little' ? '小端' : '大端'}\n- 总行数：${rows.length}\n- 正常：${summary.ok}\n- 失败：${summary.failed}\n\n| 行 | 状态 | 结果 | 输入/错误 |\n| ---: | --- | --- | --- |\n${rows.map(row => `| ${row.line} | ${row.error ? '错误' : row.verification ? row.verification.valid ? '有效' : '无效' : '正常'} | ${row.result?.hex ?? row.verification?.actualHex ?? '—'} | ${(row.error || row.input).replaceAll('|', '\\|')} |`).join('\n')}\n`;
}

export function generateCrcC(parameters: CrcParameters) {
  const digits = Math.ceil(parameters.width / 4), mask = widthMask(parameters.width), poly = parameters.reflectInput ? reflect(parameters.polynomial, parameters.width) : parameters.polynomial;
  const reflectOutput = parameters.reflectInput === parameters.reflectOutput ? '' : `\n    uint32_t reflected = 0u;\n    for (uint8_t bit = 0; bit < ${parameters.width}; ++bit) {\n        reflected = (reflected << 1) | (crc & 1u);\n        crc >>= 1;\n    }\n    crc = reflected;`;
  return `/* ${parameters.name}; poly=0x${parameters.polynomial.toString(16).toUpperCase().padStart(digits, '0')}, init=0x${parameters.initial.toString(16).toUpperCase().padStart(digits, '0')}, refin=${parameters.reflectInput}, refout=${parameters.reflectOutput}, xorout=0x${parameters.xorOutput.toString(16).toUpperCase().padStart(digits, '0')} */\nuint32_t crc_compute(const uint8_t *data, size_t length)\n{\n    uint32_t crc = 0x${parameters.initial.toString(16).toUpperCase().padStart(digits, '0')}u;\n    while (length--) {\n        crc ^= (uint32_t)(*data++)${parameters.reflectInput ? '' : ` << ${parameters.width - 8}`};\n        for (uint8_t bit = 0; bit < 8; ++bit)\n            crc = ${parameters.reflectInput ? `(crc & 1u) ? (crc >> 1) ^ 0x${poly.toString(16).toUpperCase()}u : crc >> 1` : `(crc & 0x${(2 ** (parameters.width - 1)).toString(16).toUpperCase()}u) ? (crc << 1) ^ 0x${poly.toString(16).toUpperCase()}u : crc << 1`};\n    }${reflectOutput}\n    return (crc ^ 0x${parameters.xorOutput.toString(16).toUpperCase()}u) & 0x${mask.toString(16).toUpperCase()}u;\n}`;
}

export function calculateCrcSummary(value: string, mode: CrcInputMode) {
  const bytes = inputBytes(value, mode);
  const modbus = crc16Modbus(bytes);
  return {
    length: String(bytes.length),
    crc16: `0x${modbus.toString(16).padStart(4, '0').toUpperCase()}`,
    wire: `${(modbus & 0xff).toString(16).padStart(2, '0').toUpperCase()} ${(modbus >>> 8).toString(16).padStart(2, '0').toUpperCase()}`,
    crc32: `0x${crc32(bytes).toString(16).padStart(8, '0').toUpperCase()}`,
    reverse: formatHex(swapEndian(bytes)),
  };
}

import { contiguousAddressSegments, crc32, formatHex, parseHexBytes, type AddressedDataSegment } from '../../utils/embeddedTools';
import { buildAddressedLayout, createAddressedBinary, type AddressedBinaryExport } from '../firmware/addressedLayout';

export interface SrecOverlap { address: number; length: number; previousLine: number; currentLine: number }
export interface SrecHeader { line: number; address: number; text: string; hex: string }
export interface SrecAnalysis {
  records: number;
  dataRecords: number;
  dataBytes: number;
  minAddress: number;
  maxAddress: number;
  startAddress?: number;
  countRecord?: number;
  countRecordType?: 'S5' | 'S6';
  terminationType?: 'S7' | 'S8' | 'S9';
  binary: Uint8Array;
  dataTypes: string[];
  segments: AddressedDataSegment[];
  overlaps: SrecOverlap[];
  headers: SrecHeader[];
  warnings: string[];
}

const addressBytes: Record<string, number> = { S0: 2, S1: 2, S2: 3, S3: 4, S5: 2, S6: 3, S7: 4, S8: 3, S9: 2 };

function readBigEndian(bytes: Uint8Array) {
  let value = 0;
  for (const byte of bytes) value = value * 256 + byte;
  return value;
}

function headerText(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : '.').join('');
}

export function parseSrec(content: string): SrecAnalysis {
  const lines = content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) throw new Error('Motorola SREC 内容为空');
  const memory = new Map<number, number>();
  const sourceLines = new Map<number, number>();
  const types = new Set<string>();
  const overlaps: SrecOverlap[] = [];
  const headers: SrecHeader[] = [];
  const warnings: string[] = [];
  let records = 0;
  let dataRecords = 0;
  let startAddress: number | undefined;
  let countRecord: number | undefined;
  let countRecordType: 'S5' | 'S6' | undefined;
  let terminationType: 'S7' | 'S8' | 'S9' | undefined;

  for (const [index, line] of lines.entries()) {
    const lineNumber = index + 1;
    if (!/^S[0-9]/i.test(line)) throw new Error(`第 ${lineNumber} 行缺少有效的 S 记录类型`);
    const type = line.slice(0, 2).toUpperCase();
    const width = addressBytes[type];
    if (width === undefined) throw new Error(`第 ${lineNumber} 行记录类型 ${type} 不受支持`);
    const bytes = parseHexBytes(line.slice(2));
    if (bytes.length < width + 2) throw new Error(`第 ${lineNumber} 行长度不足`);
    const count = bytes[0];
    if (bytes.length !== count + 1) throw new Error(`第 ${lineNumber} 行长度与计数字段不一致`);
    if ((Array.from(bytes).reduce((sum, byte) => sum + byte, 0) & 0xff) !== 0xff) throw new Error(`第 ${lineNumber} 行校验和错误`);
    const address = readBigEndian(bytes.slice(1, 1 + width));
    const data = bytes.slice(1 + width, -1);
    records += 1;

    if (type === 'S0') {
      headers.push({ line: lineNumber, address, text: headerText(data), hex: formatHex(data) });
    } else if (type === 'S1' || type === 'S2' || type === 'S3') {
      types.add(type);
      dataRecords += 1;
      for (let offset = 0; offset < data.length; offset += 1) {
        const target = address + offset;
        const previous = memory.get(target);
        const previousLine = sourceLines.get(target);
        if (previous !== undefined && previous !== data[offset]) throw new Error(`第 ${lineNumber} 行与第 ${previousLine} 行在地址 0x${target.toString(16).toUpperCase()} 数据冲突`);
        if (previous !== undefined && previousLine !== undefined) {
          const last = overlaps.at(-1);
          if (last && last.address + last.length === target && last.previousLine === previousLine && last.currentLine === lineNumber) last.length += 1;
          else overlaps.push({ address: target, length: 1, previousLine, currentLine: lineNumber });
        } else sourceLines.set(target, lineNumber);
        memory.set(target, data[offset]);
      }
    } else if (type === 'S5' || type === 'S6') {
      if (data.length) throw new Error(`第 ${lineNumber} 行计数记录不应包含数据`);
      if (countRecord !== undefined) throw new Error(`第 ${lineNumber} 行出现重复计数记录`);
      countRecord = address;
      countRecordType = type;
    } else {
      if (data.length) throw new Error(`第 ${lineNumber} 行终止记录不应包含数据`);
      if (terminationType) throw new Error(`第 ${lineNumber} 行出现重复终止记录`);
      startAddress = address;
      terminationType = type as 'S7' | 'S8' | 'S9';
    }
  }

  if (countRecord !== undefined && countRecord !== dataRecords) throw new Error(`SREC 计数记录声明 ${countRecord} 条数据记录，实际 ${dataRecords} 条`);
  if (countRecord === undefined) warnings.push('缺少 S5/S6 数据记录计数，无法交叉核对记录总数');
  if (!terminationType) warnings.push('缺少 S7/S8/S9 终止记录，未声明启动地址');
  const dataTypes = [...types].sort();
  const expectedTermination = dataTypes.length === 1 ? ({ S1: 'S9', S2: 'S8', S3: 'S7' } as const)[dataTypes[0] as 'S1' | 'S2' | 'S3'] : undefined;
  if (terminationType && expectedTermination && terminationType !== expectedTermination) warnings.push(`数据类型 ${dataTypes[0]} 通常对应 ${expectedTermination} 终止记录，当前为 ${terminationType}`);
  if (dataTypes.length > 1) warnings.push(`文件混用了 ${dataTypes.join('/')} 数据记录，已按各记录的绝对地址解析`);

  const addresses = [...memory.keys()].sort((a, b) => a - b);
  const minAddress = addresses[0] ?? 0;
  const maxAddress = addresses.at(-1) ?? 0;
  const span = addresses.length ? maxAddress - minAddress + 1 : 0;
  if (span > 16 * 1024 * 1024) throw new Error('SREC 地址跨度超过 16 MiB，拒绝生成超大稀疏 BIN');
  const binary = new Uint8Array(span).fill(0xff);
  for (const [address, byte] of memory) binary[address - minAddress] = byte;
  return {
    records, dataRecords, dataBytes: memory.size, minAddress, maxAddress, startAddress,
    countRecord, countRecordType, terminationType, binary, dataTypes,
    segments: contiguousAddressSegments(memory), overlaps, headers, warnings,
  };
}

export const buildSrecLayout = buildAddressedLayout;

export function createSrecBinary(analysis: SrecAnalysis, startAddress: number, endAddress: number, fillByte: number) {
  return createAddressedBinary(analysis, startAddress, endAddress, fillByte);
}

export function srecEvidence(analysis: SrecAnalysis, exported: AddressedBinaryExport, sourceName?: string) {
  return {
    schemaVersion: 1,
    kind: 'motorola-srec-layout',
    sourceName: sourceName || null,
    records: analysis.records,
    dataRecords: analysis.dataRecords,
    dataTypes: analysis.dataTypes,
    countRecord: analysis.countRecord ?? null,
    countRecordType: analysis.countRecordType ?? null,
    terminationType: analysis.terminationType ?? null,
    startAddress: analysis.startAddress ?? null,
    headers: analysis.headers,
    warnings: analysis.warnings,
    addressRange: analysis.dataBytes ? { startAddress: analysis.minAddress, endAddress: analysis.maxAddress } : null,
    layout: buildSrecLayout(analysis),
    overlaps: analysis.overlaps,
    export: {
      startAddress: exported.startAddress,
      endAddress: exported.endAddress,
      fillByte: exported.fillByte,
      outputBytes: exported.bytes.length,
      dataBytes: exported.dataBytes,
      fillBytes: exported.fillBytes,
      crc32: crc32(exported.bytes),
    },
    boundary: '填充字节只存在于导出的连续 BIN，不计入 SREC 有效数据；格式不匹配以警告保留，不猜测芯片加载地址。',
  };
}

import { crc32, type IntelHexAnalysis } from '../../utils/embeddedTools';

export const MAX_IHEX_EXPORT_SPAN = 16 * 1024 * 1024;

export interface IntelHexRegion {
  startAddress: number;
  endAddress: number;
  length: number;
}

export interface IntelHexLayout {
  segments: Array<IntelHexRegion & { crc32: number }>;
  gaps: IntelHexRegion[];
  spanBytes: number;
  dataBytes: number;
  gapBytes: number;
}

export interface IntelHexBinaryExport {
  startAddress: number;
  endAddress: number;
  fillByte: number;
  dataBytes: number;
  fillBytes: number;
  bytes: Uint8Array;
}

function region(startAddress: number, endAddress: number): IntelHexRegion {
  return { startAddress, endAddress, length: endAddress - startAddress + 1 };
}

export function buildIntelHexLayout(analysis: IntelHexAnalysis): IntelHexLayout {
  const segments = analysis.segments.map((segment) => ({
    ...region(segment.address, segment.address + segment.bytes.length - 1),
    crc32: crc32(segment.bytes),
  }));
  const gaps: IntelHexRegion[] = [];
  for (let index = 1; index < segments.length; index += 1) {
    const startAddress = segments[index - 1].endAddress + 1;
    const endAddress = segments[index].startAddress - 1;
    if (startAddress <= endAddress) gaps.push(region(startAddress, endAddress));
  }
  const spanBytes = analysis.dataBytes ? analysis.maxAddress - analysis.minAddress + 1 : 0;
  const gapBytes = gaps.reduce((sum, item) => sum + item.length, 0);
  return { segments, gaps, spanBytes, dataBytes: analysis.dataBytes, gapBytes };
}

export function createIntelHexBinary(
  analysis: IntelHexAnalysis,
  startAddress: number,
  endAddress: number,
  fillByte: number,
): IntelHexBinaryExport {
  if (!analysis.dataBytes) throw new Error('HEX 中没有可导出的数据记录');
  if (![startAddress, endAddress, fillByte].every(Number.isInteger)) throw new Error('导出地址和填充值必须是整数');
  if (startAddress < analysis.minAddress || endAddress > analysis.maxAddress) throw new Error('导出范围必须位于实际 HEX 地址范围内');
  if (endAddress < startAddress) throw new Error('导出结束地址不能小于起始地址');
  if (fillByte < 0 || fillByte > 0xff) throw new Error('填充值必须在 0x00 到 0xFF 之间');
  const span = endAddress - startAddress + 1;
  if (span > MAX_IHEX_EXPORT_SPAN) throw new Error('导出范围不能超过 16 MiB');
  const bytes = new Uint8Array(span).fill(fillByte);
  let dataBytes = 0;
  for (const segment of analysis.segments) {
    const copyStart = Math.max(startAddress, segment.address);
    const copyEnd = Math.min(endAddress, segment.address + segment.bytes.length - 1);
    if (copyStart > copyEnd) continue;
    const sourceOffset = copyStart - segment.address;
    const length = copyEnd - copyStart + 1;
    bytes.set(segment.bytes.subarray(sourceOffset, sourceOffset + length), copyStart - startAddress);
    dataBytes += length;
  }
  return { startAddress, endAddress, fillByte, dataBytes, fillBytes: span - dataBytes, bytes };
}

export function intelHexEvidence(
  analysis: IntelHexAnalysis,
  exported: IntelHexBinaryExport,
  sourceName?: string,
) {
  const layout = buildIntelHexLayout(analysis);
  return {
    schemaVersion: 1,
    kind: 'intel-hex-layout',
    sourceName: sourceName || null,
    records: analysis.records,
    dataRecords: analysis.dataRecords,
    eof: analysis.eof,
    startAddress: analysis.startAddress ?? null,
    addressRange: analysis.dataBytes ? { startAddress: analysis.minAddress, endAddress: analysis.maxAddress } : null,
    layout,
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
    boundary: '填充字节只存在于导出的连续 BIN，不计入 HEX 有效数据。地址与数值均为十进制 JSON 数字。',
  };
}

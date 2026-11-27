import { crc32, type IntelHexAnalysis } from '../../utils/embeddedTools';
import {
  buildAddressedLayout,
  createAddressedBinary,
  MAX_ADDRESSED_EXPORT_SPAN,
  type AddressedBinaryExport,
} from '../firmware/addressedLayout';

export const MAX_IHEX_EXPORT_SPAN = MAX_ADDRESSED_EXPORT_SPAN;

export const buildIntelHexLayout = buildAddressedLayout;
export type IntelHexLayout = ReturnType<typeof buildAddressedLayout>;
export type IntelHexBinaryExport = AddressedBinaryExport;

export function createIntelHexBinary(
  analysis: IntelHexAnalysis,
  startAddress: number,
  endAddress: number,
  fillByte: number,
): IntelHexBinaryExport {
  try {
    return createAddressedBinary(analysis, startAddress, endAddress, fillByte);
  } catch (reason) {
    if (reason instanceof Error && reason.message === '镜像中没有可导出的数据记录') throw new Error('HEX 中没有可导出的数据记录');
    if (reason instanceof Error && reason.message.includes('实际镜像地址范围')) throw new Error(reason.message.replace('实际镜像', '实际 HEX '));
    throw reason;
  }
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

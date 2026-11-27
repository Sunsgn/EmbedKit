import { crc32, type AddressedDataSegment } from '../../utils/embeddedTools';

export const MAX_ADDRESSED_EXPORT_SPAN = 16 * 1024 * 1024;

export interface AddressedImage {
  dataBytes: number;
  minAddress: number;
  maxAddress: number;
  segments: AddressedDataSegment[];
}

export interface AddressedRegion {
  startAddress: number;
  endAddress: number;
  length: number;
}

export interface AddressedLayout {
  segments: Array<AddressedRegion & { crc32: number }>;
  gaps: AddressedRegion[];
  spanBytes: number;
  dataBytes: number;
  gapBytes: number;
}

export interface AddressedBinaryExport {
  startAddress: number;
  endAddress: number;
  fillByte: number;
  dataBytes: number;
  fillBytes: number;
  bytes: Uint8Array;
}

function region(startAddress: number, endAddress: number): AddressedRegion {
  return { startAddress, endAddress, length: endAddress - startAddress + 1 };
}

export function buildAddressedLayout(image: AddressedImage): AddressedLayout {
  const segments = image.segments.map((segment) => ({
    ...region(segment.address, segment.address + segment.bytes.length - 1),
    crc32: crc32(segment.bytes),
  }));
  const gaps: AddressedRegion[] = [];
  for (let index = 1; index < segments.length; index += 1) {
    const startAddress = segments[index - 1].endAddress + 1;
    const endAddress = segments[index].startAddress - 1;
    if (startAddress <= endAddress) gaps.push(region(startAddress, endAddress));
  }
  const spanBytes = image.dataBytes ? image.maxAddress - image.minAddress + 1 : 0;
  const gapBytes = gaps.reduce((sum, item) => sum + item.length, 0);
  return { segments, gaps, spanBytes, dataBytes: image.dataBytes, gapBytes };
}

export function createAddressedBinary(
  image: AddressedImage,
  startAddress: number,
  endAddress: number,
  fillByte: number,
): AddressedBinaryExport {
  if (!image.dataBytes) throw new Error('镜像中没有可导出的数据记录');
  if (![startAddress, endAddress, fillByte].every(Number.isInteger)) throw new Error('导出地址和填充值必须是整数');
  if (startAddress < image.minAddress || endAddress > image.maxAddress) throw new Error('导出范围必须位于实际镜像地址范围内');
  if (endAddress < startAddress) throw new Error('导出结束地址不能小于起始地址');
  if (fillByte < 0 || fillByte > 0xff) throw new Error('填充值必须在 0x00 到 0xFF 之间');
  const span = endAddress - startAddress + 1;
  if (span > MAX_ADDRESSED_EXPORT_SPAN) throw new Error('导出范围不能超过 16 MiB');
  const bytes = new Uint8Array(span).fill(fillByte);
  let dataBytes = 0;
  for (const segment of image.segments) {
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

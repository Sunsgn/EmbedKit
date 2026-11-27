import { analyzeBinary as analyzeBinaryDomain, crc32, formatHex } from '../../utils/embeddedTools';

export const analyzeBinary = analyzeBinaryDomain;
export const MAX_BINARY_BYTES = 16 * 1024 * 1024;
export const MAX_BINARY_FINDINGS = 10_000;

export interface BinaryRange { offset: number; address: number; length: number; value: number }
export interface BinaryString { offset: number; address: number; length: number; text: string; truncated: boolean }
export interface EntropyWindow { offset: number; address: number; length: number; entropy: number }
export interface BinarySignature { id: string; label: string; offset: number; evidenceHex: string }

export interface BinaryImageAnalysis {
  schemaVersion: 1;
  baseAddress: number;
  endAddress: number | null;
  summary: ReturnType<typeof analyzeBinaryDomain>;
  blankRuns: BinaryRange[];
  blankRunsTruncated: boolean;
  strings: BinaryString[];
  stringsTruncated: boolean;
  entropy: number;
  entropyWindows: EntropyWindow[];
  entropyWindowBytes: number;
  signatures: BinarySignature[];
}

export interface BinaryDiffRange { kind: 'added' | 'removed' | 'changed'; address: number; length: number }

function validateImage(bytes: Uint8Array, baseAddress: number) {
  if (bytes.length > MAX_BINARY_BYTES) throw new Error('BIN 文件超过 16 MiB 分析上限');
  if (!Number.isSafeInteger(baseAddress) || baseAddress < 0) throw new Error('基地址必须是非负安全整数');
  if (bytes.length && !Number.isSafeInteger(baseAddress + bytes.length - 1)) throw new Error('BIN 结束地址超出安全整数范围');
}

function entropy(bytes: Uint8Array) {
  if (!bytes.length) return 0;
  const counts = new Uint32Array(256);
  for (const byte of bytes) counts[byte] += 1;
  let value = 0;
  for (const count of counts) if (count) {
    const probability = count / bytes.length;
    value -= probability * Math.log2(probability);
  }
  return value;
}

function findBlankRuns(bytes: Uint8Array, baseAddress: number, minimumLength: number) {
  const rows: BinaryRange[] = [];
  let truncated = false;
  for (let offset = 0; offset < bytes.length;) {
    const value = bytes[offset];
    if (value !== 0 && value !== 0xff) { offset += 1; continue; }
    let end = offset + 1;
    while (end < bytes.length && bytes[end] === value) end += 1;
    if (end - offset >= minimumLength) {
      if (rows.length < MAX_BINARY_FINDINGS) rows.push({ offset, address: baseAddress + offset, length: end - offset, value });
      else truncated = true;
    }
    offset = end;
  }
  return { rows, truncated };
}

function findStrings(bytes: Uint8Array, baseAddress: number, minimumLength: number) {
  const rows: BinaryString[] = [];
  let truncated = false;
  for (let offset = 0; offset < bytes.length;) {
    if (bytes[offset] < 0x20 || bytes[offset] > 0x7e) { offset += 1; continue; }
    let end = offset + 1;
    while (end < bytes.length && bytes[end] >= 0x20 && bytes[end] <= 0x7e) end += 1;
    const length = end - offset;
    if (length >= minimumLength) {
      if (rows.length < MAX_BINARY_FINDINGS) {
        const visible = bytes.subarray(offset, Math.min(end, offset + 256));
        rows.push({ offset, address: baseAddress + offset, length, text: new TextDecoder('ascii').decode(visible), truncated: length > visible.length });
      } else truncated = true;
    }
    offset = end;
  }
  return { rows, truncated };
}

const signatures = [
  { id: 'elf', label: 'ELF 可执行/目标文件', bytes: [0x7f, 0x45, 0x4c, 0x46] },
  { id: 'zip', label: 'ZIP 容器', bytes: [0x50, 0x4b, 0x03, 0x04] },
  { id: 'gzip', label: 'GZIP 数据', bytes: [0x1f, 0x8b] },
  { id: 'uf2', label: 'UF2 固件块', bytes: [0x55, 0x46, 0x32, 0x0a, 0x57, 0x51, 0x5d, 0x9e] },
  { id: 'mcuboot', label: 'MCUboot 镜像头（小端 magic）', bytes: [0x3d, 0xb8, 0xf3, 0x96] },
] as const;

function detectSignatures(bytes: Uint8Array): BinarySignature[] {
  return signatures.filter((signature) => signature.bytes.every((byte, index) => bytes[index] === byte)).map((signature) => ({
    id: signature.id,
    label: signature.label,
    offset: 0,
    evidenceHex: signature.bytes.map((byte) => byte.toString(16).padStart(2, '0').toUpperCase()).join(' '),
  }));
}

export function analyzeBinaryImage(bytes: Uint8Array, baseAddress: number, minimumStringLength = 4, entropyWindowBytes = 4096): BinaryImageAnalysis {
  validateImage(bytes, baseAddress);
  if (!Number.isInteger(minimumStringLength) || minimumStringLength < 4 || minimumStringLength > 64) throw new Error('字符串最小长度必须为 4 到 64');
  if (!Number.isInteger(entropyWindowBytes) || entropyWindowBytes < 256 || entropyWindowBytes > 1024 * 1024) throw new Error('熵窗口必须为 256 B 到 1 MiB');
  const blank = findBlankRuns(bytes, baseAddress, 16);
  const stringsResult = findStrings(bytes, baseAddress, minimumStringLength);
  const entropyWindows: EntropyWindow[] = [];
  for (let offset = 0; offset < bytes.length; offset += entropyWindowBytes) {
    const window = bytes.subarray(offset, Math.min(bytes.length, offset + entropyWindowBytes));
    entropyWindows.push({ offset, address: baseAddress + offset, length: window.length, entropy: entropy(window) });
  }
  return {
    schemaVersion: 1,
    baseAddress,
    endAddress: bytes.length ? baseAddress + bytes.length - 1 : null,
    summary: analyzeBinaryDomain(bytes),
    blankRuns: blank.rows,
    blankRunsTruncated: blank.truncated,
    strings: stringsResult.rows,
    stringsTruncated: stringsResult.truncated,
    entropy: entropy(bytes),
    entropyWindows,
    entropyWindowBytes,
    signatures: detectSignatures(bytes),
  };
}

function appendRange(rows: BinaryDiffRange[], kind: BinaryDiffRange['kind'], address: number) {
  const last = rows.at(-1);
  if (last && last.kind === kind && last.address + last.length === address) last.length += 1;
  else if (rows.length < MAX_BINARY_FINDINGS) rows.push({ kind, address, length: 1 });
}

export function compareBinaryImages(baseline: Uint8Array, baselineBase: number, current: Uint8Array, currentBase: number) {
  validateImage(baseline, baselineBase);
  validateImage(current, currentBase);
  const rows: BinaryDiffRange[] = [];
  let addedBytes = 0, removedBytes = 0, changedBytes = 0, totalRanges = 0;
  const record = (kind: BinaryDiffRange['kind'], address: number) => {
    const previousLength = rows.length;
    const last = rows.at(-1);
    const extendsLast = Boolean(last && last.kind === kind && last.address + last.length === address);
    appendRange(rows, kind, address);
    if (!extendsLast) totalRanges += 1;
    if (rows.length === previousLength && !extendsLast) return;
  };
  for (let offset = 0; offset < current.length; offset += 1) {
    const address = currentBase + offset;
    const baselineOffset = address - baselineBase;
    if (baselineOffset < 0 || baselineOffset >= baseline.length) { addedBytes += 1; record('added', address); }
    else if (current[offset] !== baseline[baselineOffset]) { changedBytes += 1; record('changed', address); }
  }
  for (let offset = 0; offset < baseline.length; offset += 1) {
    const address = baselineBase + offset;
    const currentOffset = address - currentBase;
    if (currentOffset < 0 || currentOffset >= current.length) { removedBytes += 1; record('removed', address); }
  }
  rows.sort((left, right) => left.address - right.address || left.kind.localeCompare(right.kind));
  return {
    schemaVersion: 1 as const,
    baseline: { baseAddress: baselineBase, bytes: baseline.length, crc32: crc32(baseline) },
    current: { baseAddress: currentBase, bytes: current.length, crc32: crc32(current) },
    addedBytes, removedBytes, changedBytes, ranges: rows, totalRanges, truncated: totalRanges > rows.length,
  };
}

export function binaryAnalysisEvidence(analysis: BinaryImageAnalysis, sourceName?: string) {
  return {
    ...analysis,
    sourceName: sourceName || null,
    summary: {
      size: analysis.summary.size,
      crc32: analysis.summary.crc32,
      zeroBytes: analysis.summary.zeroBytes,
      erasedBytes: analysis.summary.erasedBytes,
      headHex: formatHex(analysis.summary.head),
      tailHex: formatHex(analysis.summary.tail),
    },
    boundary: '基地址由用户显式提供；签名只验证固定文件头，不推断芯片、链接地址或可执行性。',
  };
}

export function binaryComparisonCsv(comparison: ReturnType<typeof compareBinaryImages>) {
  const rows = ['kind,start_address,end_address,length'];
  for (const item of comparison.ranges) rows.push([item.kind, `0x${item.address.toString(16).toUpperCase()}`, `0x${(item.address + item.length - 1).toString(16).toUpperCase()}`, item.length].join(','));
  return rows.join('\n');
}

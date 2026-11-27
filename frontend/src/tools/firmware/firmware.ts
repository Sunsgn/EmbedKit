import { crc32, parseIntelHex } from '../../utils/embeddedTools';
import { parseSrec } from '../srec/srec';

export interface FirmwareSegment { name: string; address: number; bytes: Uint8Array }
export type OverlapPolicy = 'reject' | 'keep-first' | 'keep-last';
export interface FirmwareDifference { startAddress: number; endAddress: number; changedBytes: number }
export interface FirmwareSetDifference extends FirmwareDifference { kind: 'added' | 'removed' | 'changed' }
export interface FirmwareHole { startAddress: number; endAddress: number; bytes: number }
export interface DecodedFirmwareArtifact { format: 'bin' | 'intel-hex' | 'motorola-srec'; segments: FirmwareSegment[]; startAddress?: number; warnings: string[] }
export interface FirmwareArtifactInput { name: string; bytes: Uint8Array; binAddress?: number }
export interface FirmwareArtifactBatchRow { name: string; byteLength: number; artifact: DecodedFirmwareArtifact | null; error: string }
export const MAX_FIRMWARE_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_FIRMWARE_BATCH_BYTES = 128 * 1024 * 1024;
function address(value: number, label: string) { if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) throw new Error(`${label}必须是 0 到 0xFFFFFFFF 的整数`); return value; }

export function decodeFirmwareArtifact(name: string, input: Uint8Array, binAddress = 0): DecodedFirmwareArtifact {
  if (!input.length) throw new Error('固件文件为空');
  const extension = name.split('.').at(-1)?.toLowerCase() ?? '', text = new TextDecoder('utf-8').decode(input), trimmed = text.trimStart();
  const hex = ['hex', 'ihx'].includes(extension) || (extension !== 'bin' && trimmed.startsWith(':'));
  const srec = ['srec', 's19', 's28', 's37', 'mot'].includes(extension) || (extension !== 'bin' && /^S[0-9]/i.test(trimmed));
  if (hex) {
    const parsed = parseIntelHex(text);
    if (!parsed.segments.length) throw new Error('Intel HEX 不包含数据记录');
    return { format: 'intel-hex', segments: parsed.segments.map((item, index) => ({ name: `${name}#${index + 1}`, ...item })), startAddress: parsed.startAddress, warnings: parsed.eof ? [] : ['Intel HEX 缺少 EOF 记录'] };
  }
  if (srec) {
    const parsed = parseSrec(text);
    if (!parsed.segments.length) throw new Error('Motorola SREC 不包含数据记录');
    return { format: 'motorola-srec', segments: parsed.segments.map((item, index) => ({ name: `${name}#${index + 1}`, ...item })), startAddress: parsed.startAddress, warnings: [] };
  }
  address(binAddress, 'BIN 基地址');
  if (binAddress + input.length - 1 > 0xffffffff) throw new Error('BIN 超出 32 位地址空间');
  return { format: 'bin', segments: [{ name, address: binAddress, bytes: Uint8Array.from(input) }], warnings: ['BIN 不包含加载地址，当前地址来自用户输入'] };
}

export function decodeFirmwareArtifacts(inputs: FirmwareArtifactInput[]): FirmwareArtifactBatchRow[] {
  if (!inputs.length) throw new Error('请选择至少一个固件文件');
  if (inputs.reduce((sum, item) => sum + item.bytes.length, 0) > MAX_FIRMWARE_BATCH_BYTES) throw new Error('批量固件总大小超过 128 MiB 上限');
  return inputs.map(input => {
    if (input.bytes.length > MAX_FIRMWARE_FILE_BYTES) return { name: input.name, byteLength: input.bytes.length, artifact: null, error: '单个固件文件超过 64 MiB 上限' };
    try { return { name: input.name, byteLength: input.bytes.length, artifact: decodeFirmwareArtifact(input.name, input.bytes, input.binAddress), error: '' }; }
    catch (reason) { return { name: input.name, byteLength: input.bytes.length, artifact: null, error: reason instanceof Error ? reason.message : String(reason) }; }
  });
}

export function mergeFirmware(segments: FirmwareSegment[], policy: OverlapPolicy = 'reject', fill = 0xff) {
  if (!segments.length || segments.every(item => item.bytes.length === 0)) throw new Error('至少需要一个非空固件分段');
  if (!Number.isInteger(fill) || fill < 0 || fill > 255) throw new Error('填充值必须是 0 到 255 的整数');
  const normalized = segments.filter(item => item.bytes.length > 0).map(item => { const start = address(item.address, `${item.name || '分段'} 基地址`); if (start + item.bytes.length - 1 > 0xffffffff) throw new Error(`${item.name || '分段'} 超出 32 位地址空间`); return { ...item, address: start }; });
  const baseAddress = Math.min(...normalized.map(item => item.address)), endAddress = Math.max(...normalized.map(item => item.address + Math.max(0, item.bytes.length - 1)));
  const span = endAddress - baseAddress + 1;
  if (span > 32 * 1024 * 1024) throw new Error('合并地址跨度超过 32 MiB');
  const bytes = new Uint8Array(span).fill(fill), occupied = new Uint8Array(span), overlaps: Array<{ address: number; previous: string; incoming: string }> = [], owner = new Map<number, string>();
  for (const segment of normalized) for (let offset = 0; offset < segment.bytes.length; offset += 1) { const index = segment.address - baseAddress + offset, absolute = segment.address + offset; if (occupied[index]) { overlaps.push({ address: absolute, previous: owner.get(index) ?? '', incoming: segment.name }); if (policy === 'reject' && bytes[index] !== segment.bytes[offset]) throw new Error(`固件分段在地址 0x${absolute.toString(16).toUpperCase()} 发生冲突`); if (policy === 'keep-first') continue; } bytes[index] = segment.bytes[offset]; occupied[index] = 1; owner.set(index, segment.name); }
  const holes: FirmwareHole[] = [];
  for (let index = 0; index < occupied.length;) {
    if (occupied[index]) { index += 1; continue; }
    const start = index; while (index < occupied.length && !occupied[index]) index += 1;
    holes.push({ startAddress: baseAddress + start, endAddress: baseAddress + index - 1, bytes: index - start });
  }
  return { baseAddress, endAddress, bytes, overlaps, holes, dataBytes: occupied.reduce((sum, value) => sum + value, 0), crc32: crc32(bytes) };
}

const portableName = (value: string) => value.replace(/\\/g, '/').split('/').at(-1) || 'firmware';

export function buildFirmwareManifest(result: ReturnType<typeof mergeFirmware>, segments: FirmwareSegment[], options: { fill: number; policy: OverlapPolicy; generatedAt?: string }) {
  return {
    schema: 'embedkit.firmware-manifest.v1',
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    range: { startAddress: result.baseAddress, endAddress: result.endAddress, imageBytes: result.bytes.length, dataBytes: result.dataBytes, fill: options.fill, crc32: result.crc32 },
    policy: options.policy,
    segments: segments.filter(item => item.bytes.length).map(item => ({ name: portableName(item.name), startAddress: item.address, endAddress: item.address + item.bytes.length - 1, bytes: item.bytes.length, crc32: crc32(item.bytes) })),
    holes: result.holes.map(item => ({ ...item })),
    overlaps: { count: result.overlaps.length, evidence: result.overlaps.slice(0, 1000).map(item => ({ ...item, previous: portableName(item.previous), incoming: portableName(item.incoming) })), truncated: result.overlaps.length > 1000 },
  };
}

export function compareFirmware(left: Uint8Array, leftAddress: number, right: Uint8Array, rightAddress: number) {
  address(leftAddress, '左侧基地址'); address(rightAddress, '右侧基地址');
  const start = Math.min(leftAddress, rightAddress), end = Math.max(leftAddress + left.length, rightAddress + right.length), differences: FirmwareDifference[] = [];
  if (end - start > 32 * 1024 * 1024) throw new Error('比较地址跨度超过 32 MiB');
  let current: FirmwareDifference | null = null, changedBytes = 0;
  for (let absolute = start; absolute < end; absolute += 1) { const li = absolute - leftAddress, ri = absolute - rightAddress, lv = li >= 0 && li < left.length ? left[li] : undefined, rv = ri >= 0 && ri < right.length ? right[ri] : undefined; if (lv !== rv) { changedBytes += 1; if (!current) current = { startAddress: absolute, endAddress: absolute, changedBytes: 1 }; else { current.endAddress = absolute; current.changedBytes += 1; } } else if (current) { differences.push(current); current = null; } }
  if (current) differences.push(current);
  return { identical: changedBytes === 0, changedBytes, differences, leftCrc32: crc32(left), rightCrc32: crc32(right) };
}

function normalizedSegmentSet(segments: FirmwareSegment[], label: string) {
  const normalized = segments.filter(item => item.bytes.length).map(item => ({ ...item, address: address(item.address, `${label}分段基地址`) })).sort((a, b) => a.address - b.address);
  const dataBytes = normalized.reduce((sum, item) => sum + item.bytes.length, 0);
  if (!normalized.length) throw new Error(`${label}至少需要一个非空分段`);
  if (dataBytes > 64 * 1024 * 1024) throw new Error(`${label}真实数据超过 64 MiB 上限`);
  for (let index = 0; index < normalized.length; index += 1) {
    const item = normalized[index]; if (item.address + item.bytes.length - 1 > 0xffffffff) throw new Error(`${label}分段 ${item.name} 超出 32 位地址空间`);
    if (index && normalized[index - 1].address + normalized[index - 1].bytes.length > item.address) throw new Error(`${label}分段 ${normalized[index - 1].name} 与 ${item.name} 地址重叠，请先解决组内归属冲突`);
  }
  return { segments: normalized, dataBytes };
}

export function compareFirmwareSegmentSets(baselineInput: FirmwareSegment[], currentInput: FirmwareSegment[], maxEvidence = 10000) {
  if (!Number.isInteger(maxEvidence) || maxEvidence < 1 || maxEvidence > 100000) throw new Error('差异证据上限必须是 1 到 100000');
  const baseline = normalizedSegmentSet(baselineInput, '基线组'), current = normalizedSegmentSet(currentInput, '当前组');
  const boundaries = [...new Set([...baseline.segments, ...current.segments].flatMap(item => [item.address, item.address + item.bytes.length]))].sort((a, b) => a - b);
  const differences: FirmwareSetDifference[] = []; let currentDifference: FirmwareSetDifference | null = null, changedBytes = 0, differenceRangeCount = 0;
  const finish = () => { if (!currentDifference) return; differenceRangeCount += 1; if (differences.length < maxEvidence) differences.push(currentDifference); currentDifference = null; };
  let baselineIndex = 0, currentIndex = 0;
  for (let boundary = 0; boundary + 1 < boundaries.length; boundary += 1) {
    const start = boundaries[boundary], end = boundaries[boundary + 1];
    while (baselineIndex < baseline.segments.length && baseline.segments[baselineIndex].address + baseline.segments[baselineIndex].bytes.length <= start) baselineIndex += 1;
    while (currentIndex < current.segments.length && current.segments[currentIndex].address + current.segments[currentIndex].bytes.length <= start) currentIndex += 1;
    const left = baseline.segments[baselineIndex], right = current.segments[currentIndex], leftActive = left && left.address <= start && left.address + left.bytes.length >= end, rightActive = right && right.address <= start && right.address + right.bytes.length >= end;
    if (!leftActive && !rightActive) { finish(); continue; }
    for (let absolute = start; absolute < end; absolute += 1) {
      const leftValue = leftActive ? left.bytes[absolute - left.address] : undefined, rightValue = rightActive ? right.bytes[absolute - right.address] : undefined;
      const kind: FirmwareSetDifference['kind'] | null = leftValue === rightValue ? null : leftValue === undefined ? 'added' : rightValue === undefined ? 'removed' : 'changed';
      if (!kind) { finish(); continue; }
      changedBytes += 1;
      if (currentDifference && currentDifference.kind === kind && currentDifference.endAddress + 1 === absolute) { currentDifference.endAddress = absolute; currentDifference.changedBytes += 1; }
      else { finish(); currentDifference = { kind, startAddress: absolute, endAddress: absolute, changedBytes: 1 }; }
    }
  }
  finish();
  const manifest = (value: ReturnType<typeof normalizedSegmentSet>) => value.segments.map(item => ({ name: portableName(item.name), startAddress: item.address, endAddress: item.address + item.bytes.length - 1, bytes: item.bytes.length, crc32: crc32(item.bytes) }));
  return { identical: changedBytes === 0, changedBytes, differenceRangeCount, differences, evidenceTruncated: differenceRangeCount > differences.length, baseline: { dataBytes: baseline.dataBytes, segments: manifest(baseline) }, current: { dataBytes: current.dataBytes, segments: manifest(current) } };
}

export function firmwareSetComparisonCsv(result: ReturnType<typeof compareFirmwareSegmentSets>) {
  const segmentRows = (side: 'baseline' | 'current', items: typeof result.baseline.segments) => items.map(item => `"segment","${side}","${item.name.replaceAll('"', '""')}","0x${item.startAddress.toString(16).toUpperCase()}","0x${item.endAddress.toString(16).toUpperCase()}","${item.bytes}","0x${item.crc32.toString(16).padStart(8, '0').toUpperCase()}"`);
  return ['Record,SideOrKind,Name,StartAddress,EndAddress,Bytes,CRC32', ...segmentRows('baseline', result.baseline.segments), ...segmentRows('current', result.current.segments), ...result.differences.map(item => `"difference","${item.kind}","","0x${item.startAddress.toString(16).toUpperCase()}","0x${item.endAddress.toString(16).toUpperCase()}","${item.changedBytes}",""`)].join('\r\n');
}

export function firmwareComparisonCsv(result: ReturnType<typeof compareFirmware>) {
  return ['StartAddress,EndAddress,ChangedBytes', ...result.differences.map(item => `"0x${item.startAddress.toString(16).toUpperCase()}","0x${item.endAddress.toString(16).toUpperCase()}","${item.changedBytes}"`)].join('\r\n');
}

export function firmwareComparisonMarkdown(result: ReturnType<typeof compareFirmware>, leftName: string, rightName: string) {
  return `# 固件差异报告\n\n- 左侧：${portableName(leftName)}\n- 右侧：${portableName(rightName)}\n- 是否一致：${result.identical ? '是' : '否'}\n- 差异字节：${result.changedBytes}\n- 差异区间：${result.differences.length}\n- 左侧 CRC32：0x${result.leftCrc32.toString(16).padStart(8, '0').toUpperCase()}\n- 右侧 CRC32：0x${result.rightCrc32.toString(16).padStart(8, '0').toUpperCase()}\n\n| 起始地址 | 结束地址 | 差异字节 |\n| --- | --- | ---: |\n${result.differences.map(item => `| 0x${item.startAddress.toString(16).toUpperCase()} | 0x${item.endAddress.toString(16).toUpperCase()} | ${item.changedBytes} |`).join('\n')}\n`;
}

export function cropFirmware(bytes: Uint8Array, baseAddress: number, startAddress: number, endAddress: number): FirmwareSegment {
  address(baseAddress, '固件基地址'); address(startAddress, '裁剪起始地址'); address(endAddress, '裁剪结束地址');
  if (startAddress > endAddress) throw new Error('裁剪起始地址不能大于结束地址');
  const imageEnd = baseAddress + bytes.length - 1;
  if (!bytes.length || startAddress < baseAddress || endAddress > imageEnd) throw new Error(`裁剪范围必须位于固件地址 0x${baseAddress.toString(16).toUpperCase()}–0x${Math.max(baseAddress, imageEnd).toString(16).toUpperCase()} 内`);
  return { name: 'cropped.bin', address: startAddress, bytes: bytes.slice(startAddress - baseAddress, endAddress - baseAddress + 1) };
}

export function splitFirmware(bytes: Uint8Array, baseAddress: number, chunkBytes: number): FirmwareSegment[] {
  address(baseAddress, '固件基地址');
  if (!Number.isInteger(chunkBytes) || chunkBytes < 1) throw new Error('分割大小必须是正整数');
  const chunks = Math.ceil(bytes.length / chunkBytes);
  if (chunks > 256) throw new Error('分割结果超过 256 个文件上限');
  return Array.from({ length: chunks }, (_, index) => ({ name: `firmware-${String(index + 1).padStart(3, '0')}.bin`, address: baseAddress + index * chunkBytes, bytes: bytes.slice(index * chunkBytes, (index + 1) * chunkBytes) }));
}

const hexByte = (value: number) => value.toString(16).padStart(2, '0').toUpperCase();
const intelRecord = (type: number, offset: number, data: number[]) => { const body = [data.length, offset >> 8, offset & 0xff, type, ...data], checksum = (-body.reduce((sum, value) => sum + value, 0)) & 0xff; return `:${body.map(hexByte).join('')}${hexByte(checksum)}`; };

export function encodeIntelHex(segment: FirmwareSegment, recordBytes = 16) {
  address(segment.address, '分段基地址');
  if (!Number.isInteger(recordBytes) || recordBytes < 1 || recordBytes > 255) throw new Error('HEX 每记录字节数必须是 1 到 255');
  const lines: string[] = []; let upper = -1;
  for (let offset = 0; offset < segment.bytes.length;) { const absolute = segment.address + offset, nextUpper = absolute >>> 16; if (nextUpper !== upper) { upper = nextUpper; lines.push(intelRecord(4, 0, [upper >> 8, upper & 0xff])); } const low = absolute & 0xffff, length = Math.min(recordBytes, segment.bytes.length - offset, 0x10000 - low); lines.push(intelRecord(0, low, [...segment.bytes.slice(offset, offset + length)])); offset += length; }
  lines.push(intelRecord(1, 0, [])); return `${lines.join('\n')}\n`;
}

export function encodeSrec(segment: FirmwareSegment, recordBytes = 16) {
  address(segment.address, '分段基地址');
  if (!Number.isInteger(recordBytes) || recordBytes < 1 || recordBytes > 250) throw new Error('SREC 每记录字节数必须是 1 到 250');
  const end = segment.address + Math.max(0, segment.bytes.length - 1), width = end <= 0xffff ? 2 : end <= 0xffffff ? 3 : 4, dataType = width === 2 ? 1 : width === 3 ? 2 : 3, endType = width === 2 ? 9 : width === 3 ? 8 : 7;
  const record = (type: number, target: number, data: number[]) => { const addressData = Array.from({ length: width }, (_, index) => (target >>> ((width - index - 1) * 8)) & 0xff), count = width + data.length + 1, checksum = ~(count + [...addressData, ...data].reduce((sum, value) => sum + value, 0)) & 0xff; return `S${type}${[count, ...addressData, ...data, checksum].map(hexByte).join('')}`; };
  const lines: string[] = []; for (let offset = 0; offset < segment.bytes.length; offset += recordBytes) lines.push(record(dataType, segment.address + offset, [...segment.bytes.slice(offset, offset + recordBytes)])); lines.push(record(endType, segment.address, [])); return `${lines.join('\n')}\n`;
}

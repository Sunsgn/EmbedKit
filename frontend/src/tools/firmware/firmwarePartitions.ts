import type { FirmwareSegment } from './firmware';

export const MAX_PARTITION_TABLE_BYTES = 256 * 1024;
export const MAX_FIRMWARE_PARTITIONS = 256;
export interface FirmwarePartition {
  sourceLine: number;
  name: string;
  startAddress: number;
  endAddress: number;
  policy: 'allow' | 'deny';
}
export interface FirmwarePartitionDiagnostic { sourceLine: number; message: string }

function splitCsv(line: string) {
  const cells: string[] = [];
  let value = '', quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') { value += '"'; index += 1; }
      else quoted = !quoted;
    } else if (character === ',' && !quoted) { cells.push(value.trim()); value = ''; }
    else value += character;
  }
  if (quoted) throw new Error('CSV 引号没有闭合');
  cells.push(value.trim());
  return cells;
}
function parseAddress(value: string, label: string) {
  const normalized = value.trim();
  if (!/^(?:0x[\da-f]+|\d+)$/i.test(normalized)) throw new Error(`${label}必须是十进制或 0x 十六进制地址`);
  const result = Number.parseInt(normalized, /^0x/i.test(normalized) ? 16 : 10);
  if (!Number.isInteger(result) || result < 0 || result > 0xffffffff) throw new Error(`${label}必须位于 0 到 0xFFFFFFFF`);
  return result;
}

export function parseFirmwarePartitionCsv(source: string) {
  if (new Blob([source]).size > MAX_PARTITION_TABLE_BYTES) throw new Error('分区表超过 256 KiB 上限');
  const lines = source.replace(/^\uFEFF/, '').split(/\r?\n/);
  const headerLine = lines.findIndex((line) => line.trim() && !line.trim().startsWith('#'));
  if (headerLine < 0) throw new Error('分区表为空');
  const headers = splitCsv(lines[headerLine]).map((header) => header.toLowerCase());
  const indexes = {
    name: headers.findIndex((item) => ['name', 'partition', '名称', '分区'].includes(item)),
    start: headers.findIndex((item) => ['start_address', 'start', 'base_address', '起始地址'].includes(item)),
    end: headers.findIndex((item) => ['end_address', 'end', '结束地址'].includes(item)),
    policy: headers.findIndex((item) => ['policy', 'access', '策略'].includes(item)),
  };
  if (Object.values(indexes).some((index) => index < 0)) throw new Error('分区表头必须包含 name、start_address、end_address、policy');
  const partitions: FirmwarePartition[] = [], diagnostics: FirmwarePartitionDiagnostic[] = [];
  for (let index = headerLine + 1; index < lines.length; index += 1) {
    if (!lines[index].trim() || lines[index].trim().startsWith('#')) continue;
    if (partitions.length >= MAX_FIRMWARE_PARTITIONS) { diagnostics.push({ sourceLine: index + 1, message: `超过 ${MAX_FIRMWARE_PARTITIONS} 个分区上限，后续记录未处理` }); break; }
    try {
      const cells = splitCsv(lines[index]), name = cells[indexes.name]?.trim().slice(0, 120);
      if (!name) throw new Error('分区名称为空');
      const startAddress = parseAddress(cells[indexes.start] ?? '', '起始地址');
      const endAddress = parseAddress(cells[indexes.end] ?? '', '结束地址');
      if (endAddress < startAddress) throw new Error('结束地址不能小于起始地址');
      const policyValue = cells[indexes.policy]?.trim().toLowerCase();
      const policy = ['allow', 'allowed', '允许'].includes(policyValue) ? 'allow' : ['deny', 'denied', 'forbid', '禁止'].includes(policyValue) ? 'deny' : null;
      if (!policy) throw new Error('policy 必须是 allow 或 deny');
      partitions.push({ sourceLine: index + 1, name, startAddress, endAddress, policy });
    } catch (reason) { diagnostics.push({ sourceLine: index + 1, message: reason instanceof Error ? reason.message : String(reason) }); }
  }
  if (!partitions.length) throw new Error('分区表没有有效记录');
  const sorted = [...partitions].sort((left, right) => left.startAddress - right.startAddress || left.endAddress - right.endAddress);
  for (let index = 1; index < sorted.length; index += 1) {
    if (sorted[index].startAddress <= sorted[index - 1].endAddress) throw new Error(`分区 ${sorted[index - 1].name} 与 ${sorted[index].name} 地址重叠`);
  }
  return { partitions: sorted, diagnostics };
}

export function validateFirmwarePartitions(segments: FirmwareSegment[], partitions: FirmwarePartition[]) {
  if (!segments.length) throw new Error('请先导入至少一个固件分段');
  if (!partitions.length) throw new Error('分区表没有有效记录');
  const rows = segments.filter((segment) => segment.bytes.length).map((segment) => {
    const startAddress = segment.address, endAddress = segment.address + segment.bytes.length - 1;
    if (!Number.isInteger(startAddress) || startAddress < 0 || endAddress > 0xffffffff) return { name: segment.name, startAddress, endAddress, bytes: segment.bytes.length, status: 'invalid-address' as const, partitions: [], message: '固件段地址超出 32 位范围' };
    const overlaps = partitions.filter((partition) => partition.startAddress <= endAddress && partition.endAddress >= startAddress);
    const denied = overlaps.filter((partition) => partition.policy === 'deny');
    const containing = overlaps.find((partition) => partition.policy === 'allow' && partition.startAddress <= startAddress && partition.endAddress >= endAddress);
    if (denied.length) return { name: segment.name, startAddress, endAddress, bytes: segment.bytes.length, status: 'prohibited' as const, partitions: denied.map((item) => item.name), message: `与禁止分区 ${denied.map((item) => item.name).join('、')} 相交` };
    if (containing) return { name: segment.name, startAddress, endAddress, bytes: segment.bytes.length, status: 'valid' as const, partitions: [containing.name], message: `完整位于允许分区 ${containing.name}` };
    if (overlaps.length) return { name: segment.name, startAddress, endAddress, bytes: segment.bytes.length, status: 'crosses-boundary' as const, partitions: overlaps.map((item) => item.name), message: '固件段跨越分区边界或超出允许分区' };
    return { name: segment.name, startAddress, endAddress, bytes: segment.bytes.length, status: 'unassigned' as const, partitions: [], message: '固件段未落入任何已声明分区' };
  });
  return {
    schema: 'embedkit.firmware-partition-validation.v1' as const,
    version: 1 as const,
    valid: rows.length > 0 && rows.every((row) => row.status === 'valid'),
    partitionCount: partitions.length,
    segmentCount: rows.length,
    rows,
    partitions: partitions.map(({ sourceLine, ...partition }) => ({ ...partition, sourceLine })),
    boundary: '地址端点均包含；分区不得重叠；每个固件段必须完整位于一个 allow 分区且不得接触 deny 分区。',
  };
}

export function firmwarePartitionValidationCsv(result: ReturnType<typeof validateFirmwarePartitions>) {
  const cell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
  return [
    ['segment', 'start_address', 'end_address', 'bytes', 'status', 'partitions', 'message'],
    ...result.rows.map((row) => [row.name, `0x${row.startAddress.toString(16).toUpperCase()}`, `0x${row.endAddress.toString(16).toUpperCase()}`, row.bytes, row.status, row.partitions.join(';'), row.message]),
  ].map((row) => row.map(cell).join(',')).join('\n');
}

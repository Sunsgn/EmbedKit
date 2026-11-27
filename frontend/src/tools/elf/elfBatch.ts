import type { ElfAddressLookup } from '../../services/elfAgent';

export const ELF_BATCH_MAX_BYTES = 64 * 1024;
export const ELF_BATCH_MAX_ADDRESSES = 200;

export interface ElfBatchAddress { index: number; sourceLine: number; role: string; address: string }
export interface ElfBatchDiagnostic { sourceLine: number; message: string; text: string }
export interface ParsedElfAddressBatch { entries: ElfBatchAddress[]; diagnostics: ElfBatchDiagnostic[]; truncated: boolean }
export interface ElfBatchResolution extends ElfBatchAddress { status: 'resolved' | 'unresolved' | 'error'; lookup: ElfAddressLookup | null; error: string }

function csvCells(line: string) {
  const cells: string[] = []; let value = '', quoted = false;
  for (let index = 0; index < line.length; index += 1) { const character = line[index]; if (character === '"') { if (quoted && line[index + 1] === '"') { value += '"'; index += 1; } else quoted = !quoted; } else if (character === ',' && !quoted) { cells.push(value.trim()); value = ''; } else value += character; }
  cells.push(value.trim()); return cells;
}
function normalizedAddress(value: string) {
  const match = value.match(/(?:0x)?[0-9a-f]{8,16}/i); if (!match) return null;
  return `0x${match[0].replace(/^0x/i, '').toUpperCase()}`;
}

export function parseElfAddressBatch(source: string, maxAddresses = ELF_BATCH_MAX_ADDRESSES): ParsedElfAddressBatch {
  if (new TextEncoder().encode(source).length > ELF_BATCH_MAX_BYTES) throw new Error('地址清单超过 64 KiB 上限');
  if (!Number.isInteger(maxAddresses) || maxAddresses < 1 || maxAddresses > 1000) throw new Error('最大地址数必须是 1 到 1000');
  const lines = source.split(/\r?\n/), entries: ElfBatchAddress[] = [], diagnostics: ElfBatchDiagnostic[] = [];
  let header: { pc?: number; lr?: number; address?: number; role?: number } | null = null, total = 0;
  lines.forEach((raw, lineIndex) => {
    const text = raw.trim(); if (!text) return;
    const cells = csvCells(raw), lower = cells.map(cell => cell.trim().toLowerCase());
    if (!header && lower.some(cell => ['pc', 'lr', 'address', '地址'].includes(cell))) { header = { pc: lower.indexOf('pc') >= 0 ? lower.indexOf('pc') : undefined, lr: lower.indexOf('lr') >= 0 ? lower.indexOf('lr') : undefined, address: lower.findIndex(cell => cell === 'address' || cell === '地址') >= 0 ? lower.findIndex(cell => cell === 'address' || cell === '地址') : undefined, role: lower.findIndex(cell => cell === 'role' || cell === '类型') >= 0 ? lower.findIndex(cell => cell === 'role' || cell === '类型') : undefined }; return; }
    const candidates: Array<{ role: string; value: string }> = [];
    if (header) {
      if (header.pc !== undefined) candidates.push({ role: 'PC', value: cells[header.pc] ?? '' });
      if (header.lr !== undefined) candidates.push({ role: 'LR', value: cells[header.lr] ?? '' });
      if (header.address !== undefined) candidates.push({ role: header.role === undefined ? 'ADDR' : (cells[header.role] || 'ADDR').slice(0, 24), value: cells[header.address] ?? '' });
    } else {
      const address = normalizedAddress(text), role = text.match(/^\s*([\w.-]{1,24})\s*[,;:\t ]/i)?.[1] ?? 'ADDR';
      if (address) candidates.push({ role: role.toUpperCase(), value: address });
    }
    const valid = candidates.map(candidate => ({ ...candidate, address: normalizedAddress(candidate.value) })).filter((candidate): candidate is { role: string; value: string; address: string } => candidate.address !== null);
    if (!valid.length) { diagnostics.push({ sourceLine: lineIndex + 1, message: '未找到 8–16 位十六进制地址', text: text.slice(0, 300) }); return; }
    total += valid.length;
    for (const candidate of valid) if (entries.length < maxAddresses) entries.push({ index: entries.length + 1, sourceLine: lineIndex + 1, role: candidate.role, address: candidate.address });
  });
  if (!entries.length) throw new Error('地址清单中没有可解析的 PC、LR 或地址');
  return { entries, diagnostics, truncated: total > maxAddresses };
}

export async function resolveElfAddressBatch(entries: ElfBatchAddress[], resolver: (address: string) => Promise<ElfAddressLookup>, options: { signal?: AbortSignal; concurrency?: number; onProgress?: (completed: number, total: number) => void } = {}) {
  const concurrency = Math.max(1, Math.min(8, Math.floor(options.concurrency ?? 4))), results = new Array<ElfBatchResolution>(entries.length);
  let cursor = 0, completed = 0;
  const worker = async () => {
    while (cursor < entries.length) {
      if (options.signal?.aborted) throw new DOMException('批量地址定位已取消', 'AbortError');
      const position = cursor++, entry = entries[position];
      try { const lookup = await resolver(entry.address); results[position] = { ...entry, status: lookup.match === 'unresolved' ? 'unresolved' : 'resolved', lookup, error: '' }; }
      catch (reason) { results[position] = { ...entry, status: 'error', lookup: null, error: reason instanceof Error ? reason.message : String(reason) }; }
      completed += 1; options.onProgress?.(completed, entries.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, () => worker()));
  return results;
}

export function elfBatchCsv(results: ElfBatchResolution[]) {
  const cell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
  return ['sourceLine,role,requested,status,normalized,symbol,offset,section,source,error', ...results.map(item => [item.sourceLine, item.role, item.address, item.status, item.lookup?.normalizedAddress, item.lookup?.symbol?.name, item.lookup?.symbol?.offset, item.lookup?.section?.name, item.lookup?.source ? `${item.lookup.source.file}:${item.lookup.source.line}:${item.lookup.source.column}` : '', item.error || item.lookup?.note].map(cell).join(','))].join('\r\n');
}

import { describe, expect, it, vi } from 'vitest';
import { elfBatchCsv, parseElfAddressBatch, resolveElfAddressBatch } from './elfBatch';

describe('ELF batch address workflow', () => {
  it('imports HardFault frame CSV and preserves source lines and roles', () => {
    const parsed = parseElfAddressBatch('frame,startLine,endLine,pc,lr,cfsr\n1,4,5,0x08001001,0xFFFFFFF9,0x200\n2,9,10,0x08002001,,0');
    expect(parsed.entries).toEqual([
      { index: 1, sourceLine: 2, role: 'PC', address: '0x08001001' },
      { index: 2, sourceLine: 2, role: 'LR', address: '0xFFFFFFF9' },
      { index: 3, sourceLine: 3, role: 'PC', address: '0x08002001' },
    ]);
  });
  it('isolates invalid lines and reports address truncation', () => {
    const parsed = parseElfAddressBatch('PC 08001001\nnot an address\nLR 08002001', 1);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.diagnostics).toMatchObject([{ sourceLine: 2 }]);
    expect(parsed.truncated).toBe(true);
  });
  it('resolves concurrently while retaining per-address failures and export evidence', async () => {
    const entries = parseElfAddressBatch('PC 08001001\nLR 08002001').entries;
    const resolver = vi.fn(async (address: string) => { if (address.endsWith('2001')) throw new Error('Agent session expired'); return { requestedAddress: address, normalizedAddress: '0x08001000', thumbBitCleared: true, match: 'inside-symbol' as const, confidence: 'high' as const, symbol: { name: 'main', offset: '0x4' } as never, section: null, source: null, note: 'symbol' }; });
    const results = await resolveElfAddressBatch(entries, resolver, { concurrency: 2 });
    expect(results.map(item => item.status)).toEqual(['resolved', 'error']);
    expect(elfBatchCsv(results)).toContain('Agent session expired');
  });
});

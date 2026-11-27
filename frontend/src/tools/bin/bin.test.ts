import { describe, expect, it } from 'vitest';
import { analyzeBinary, analyzeBinaryImage, compareBinaryImages } from './bin';

describe('BIN file tool domain', () => {
  it('summarizes size, CRC32 and blank byte counts', () => {
    expect(analyzeBinary(Uint8Array.from([0, 0xff, 1, 0xff]))).toMatchObject({ size: 4, crc32: 0xabc5353d, zeroBytes: 1, erasedBytes: 2 });
  });

  it('returns safe empty previews for an empty file', () => {
    const result = analyzeBinary(new Uint8Array());
    expect(result.size).toBe(0);
    expect([...result.head]).toEqual([]);
    expect([...result.tail]).toEqual([]);
  });

  it('limits head and tail previews without changing input', () => {
    const bytes = Uint8Array.from({ length: 64 }, (_, index) => index);
    const before = [...bytes];
    const result = analyzeBinary(bytes);
    expect([...result.head]).toEqual(before.slice(0, 32));
    expect([...result.tail]).toEqual(before.slice(-16));
    expect([...bytes]).toEqual(before);
  });

  it('locates blank runs, strings, entropy windows and known headers at an explicit base', () => {
    const bytes = Uint8Array.from([
      0x7f, 0x45, 0x4c, 0x46,
      ...new TextEncoder().encode('version=1.2.3\0'),
      ...new Array(20).fill(0xff),
    ]);
    const result = analyzeBinaryImage(bytes, 0x08000000, 6, 16 * 16);
    expect(result).toMatchObject({
      schemaVersion: 1,
      baseAddress: 0x08000000,
      endAddress: 0x08000000 + bytes.length - 1,
      signatures: [{ id: 'elf', offset: 0 }],
      strings: [{ offset: 1, address: 0x08000001, text: expect.stringContaining('ELFversion=1.2.3') }],
      blankRuns: [{ value: 0xff, length: 20 }],
    });
    expect(result.entropyWindows).toHaveLength(1);
  });

  it('compares absolute BIN ranges as added, removed and changed evidence', () => {
    const comparison = compareBinaryImages(
      Uint8Array.from([1, 2, 3, 4]),
      0x1000,
      Uint8Array.from([9, 3, 4, 5]),
      0x1001,
    );
    expect(comparison).toMatchObject({ addedBytes: 1, removedBytes: 1, changedBytes: 1, truncated: false });
    expect(comparison.ranges).toEqual([
      { kind: 'removed', address: 0x1000, length: 1 },
      { kind: 'changed', address: 0x1001, length: 1 },
      { kind: 'added', address: 0x1004, length: 1 },
    ]);
  });

  it('validates resource and analysis parameters', () => {
    expect(() => analyzeBinaryImage(new Uint8Array(), -1)).toThrow('基地址');
    expect(() => analyzeBinaryImage(new Uint8Array(), 0, 3)).toThrow('4 到 64');
    expect(() => analyzeBinaryImage(new Uint8Array(), 0, 4, 128)).toThrow('256 B');
  });
});

import { describe, expect, it } from 'vitest';
import { buildIntelHexLayout, createIntelHexBinary, intelHexEvidence, parseIntelHex } from './ihex';

const sparseHex = ':020000040800F2\n:020000000102FB\n:020004000304F3\n:00000001FF';

describe('Intel HEX tool domain', () => {
  it('parses extended addresses and preserves real segments and gaps', () => {
    const result = parseIntelHex(sparseHex);
    expect(result).toMatchObject({ records: 4, dataRecords: 2, dataBytes: 4, minAddress: 0x08000000, maxAddress: 0x08000005, eof: true });
    expect([...result.binary]).toEqual([1, 2, 0xff, 0xff, 3, 4]);
    expect(result.segments.map(item => [item.address, [...item.bytes]])).toEqual([[0x08000000, [1, 2]], [0x08000004, [3, 4]]]);
    expect(buildIntelHexLayout(result)).toMatchObject({
      spanBytes: 6,
      dataBytes: 4,
      gapBytes: 2,
      gaps: [{ startAddress: 0x08000002, endAddress: 0x08000003, length: 2 }],
    });
  });

  it('exports an explicit subrange with a selected fill byte and auditable evidence', () => {
    const result = parseIntelHex(sparseHex);
    const exported = createIntelHexBinary(result, 0x08000001, 0x08000004, 0xaa);
    expect([...exported.bytes]).toEqual([2, 0xaa, 0xaa, 3]);
    expect(exported).toMatchObject({ dataBytes: 2, fillBytes: 2, fillByte: 0xaa });
    expect(intelHexEvidence(result, exported, 'release.hex')).toMatchObject({
      schemaVersion: 1,
      kind: 'intel-hex-layout',
      sourceName: 'release.hex',
      export: { outputBytes: 4, dataBytes: 2, fillBytes: 2, fillByte: 0xaa },
    });
  });

  it('reports same-byte overlap sources and conflicting source lines', () => {
    const repeated = parseIntelHex(':020000000102FB\n:0100010002FC\n:00000001FF');
    expect(repeated.overlaps).toEqual([{ address: 1, length: 1, previousLine: 1, currentLine: 2 }]);
    expect(() => parseIntelHex(':0100000001FE\n:0100000002FD\n:00000001FF')).toThrow('第 2 行与第 1 行');
  });

  it('parses a start linear address record', () => {
    expect(parseIntelHex(':0400000508000010DF\n:00000001FF').startAddress).toBe(0x08000010);
  });

  it('rejects malformed records and unsafe or invalid export ranges', () => {
    expect(() => parseIntelHex('00000001FF')).toThrow('缺少冒号');
    expect(() => parseIntelHex(':0200000001FD')).toThrow('长度');
    expect(() => parseIntelHex(':020000000102FC')).toThrow('校验和');
    expect(() => parseIntelHex(':020000040000FA\n:0100000001FE\n:020000040101F8\n:0100000001FE\n:00000001FF')).toThrow('16 MiB');
    const result = parseIntelHex(sparseHex);
    expect(() => createIntelHexBinary(result, result.minAddress - 1, result.maxAddress, 0xff)).toThrow('实际 HEX 地址范围');
    expect(() => createIntelHexBinary(result, result.maxAddress, result.minAddress, 0xff)).toThrow('结束地址');
    expect(() => createIntelHexBinary(result, result.minAddress, result.maxAddress, 256)).toThrow('0x00 到 0xFF');
  });
});

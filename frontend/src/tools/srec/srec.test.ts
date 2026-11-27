import { describe, expect, it } from 'vitest';
import { buildSrecLayout, createSrecBinary, parseSrec, srecEvidence } from './srec';

function record(type: number, address: number, width: number, data: number[] = []) {
  const addressData = Array.from({ length: width }, (_, index) => Math.floor(address / 2 ** ((width - index - 1) * 8)) & 0xff);
  const count = width + data.length + 1;
  const body = [count, ...addressData, ...data];
  const checksum = 0xff - (body.reduce((sum, byte) => sum + byte, 0) & 0xff);
  return `S${type}${[...body, checksum].map((byte) => byte.toString(16).padStart(2, '0').toUpperCase()).join('')}`;
}

const sparse = [record(0, 0, 2, [0x41, 0x50, 0x50]), record(1, 0x10, 2, [1, 2]), record(1, 0x14, 2, [3, 4]), record(5, 2, 2), record(9, 0x10, 2)].join('\n');

describe('Motorola SREC tool domain', () => {
  it('preserves S0, count, termination, real segments and gaps', () => {
    const result = parseSrec(sparse);
    expect(result).toMatchObject({
      records: 5, dataRecords: 2, dataBytes: 4, minAddress: 0x10, maxAddress: 0x15,
      startAddress: 0x10, countRecord: 2, countRecordType: 'S5', terminationType: 'S9', dataTypes: ['S1'],
      headers: [{ line: 1, address: 0, text: 'APP' }],
      warnings: [],
    });
    expect(result.segments.map((item) => [item.address, [...item.bytes]])).toEqual([[0x10, [1, 2]], [0x14, [3, 4]]]);
    expect(buildSrecLayout(result)).toMatchObject({ spanBytes: 6, dataBytes: 4, gapBytes: 2, gaps: [{ startAddress: 0x12, endAddress: 0x13, length: 2 }] });
  });

  it('exports selected ranges and versioned evidence without counting fill as data', () => {
    const result = parseSrec(sparse);
    const exported = createSrecBinary(result, 0x11, 0x14, 0xaa);
    expect([...exported.bytes]).toEqual([2, 0xaa, 0xaa, 3]);
    expect(srecEvidence(result, exported, 'release.s19')).toMatchObject({
      schemaVersion: 1,
      kind: 'motorola-srec-layout',
      sourceName: 'release.s19',
      export: { outputBytes: 4, dataBytes: 2, fillBytes: 2, fillByte: 0xaa },
    });
  });

  it('reports overlap sources, conflicts and malformed format evidence', () => {
    const repeated = parseSrec([record(1, 0x10, 2, [1, 2]), record(1, 0x11, 2, [2]), record(5, 2, 2), record(9, 0, 2)].join('\n'));
    expect(repeated.overlaps).toEqual([{ address: 0x11, length: 1, previousLine: 1, currentLine: 2 }]);
    expect(() => parseSrec([record(1, 0x10, 2, [1]), record(1, 0x10, 2, [2])].join('\n'))).toThrow('第 2 行与第 1 行');
    expect(() => parseSrec(`${sparse.slice(0, -1)}0`)).toThrow('校验和');
    expect(() => parseSrec(sparse.replace(record(5, 2, 2), record(5, 3, 2)))).toThrow('声明 3');
  });

  it('warns rather than guessing when optional records or conventions are absent', () => {
    const noMetadata = parseSrec(record(2, 0x100, 3, [1]));
    expect(noMetadata.warnings).toEqual(expect.arrayContaining([expect.stringContaining('缺少 S5/S6'), expect.stringContaining('缺少 S7/S8/S9')]));
    const mismatch = parseSrec([record(2, 0x100, 3, [1]), record(5, 1, 2), record(9, 0, 2)].join('\n'));
    expect(mismatch.warnings).toContain('数据类型 S2 通常对应 S8 终止记录，当前为 S9');
  });

  it('rejects sparse images and invalid export boundaries', () => {
    expect(() => parseSrec([record(3, 0, 4, [1]), record(3, 0x01000001, 4, [1])].join('\n'))).toThrow('16 MiB');
    const result = parseSrec(sparse);
    expect(() => createSrecBinary(result, 0x0f, 0x15, 0xff)).toThrow('实际镜像地址范围');
    expect(() => createSrecBinary(result, 0x10, 0x15, -1)).toThrow('0x00 到 0xFF');
  });
});

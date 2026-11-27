import { describe, expect, it } from 'vitest';
import { analyzeMap } from './map';
import { buildMapTrend, mapTrendCsv } from './mapTrend';

const gnu = (textSize: number, dataSize: number) => analyzeMap(`Memory Configuration
Name Origin Length Attributes
FLASH 0x08000000 0x10000 xr
RAM 0x20000000 0x4000 xrw
Linker script and memory map
.text 0x08000000 0x${textSize.toString(16)}
.data 0x20000000 0x${dataSize.toString(16)}`);

describe('MAP multi-version trend', () => {
  it('computes consecutive deltas for comparable real analyses', () => {
    const trend = buildMapTrend([
      { version: 'v1', fileName: 'v1.map', analysis: gnu(0x100, 0x20) },
      { version: 'v2', fileName: 'v2.map', analysis: gnu(0x120, 0x24) },
      { version: 'v3', fileName: 'v3.map', analysis: gnu(0x110, 0x24) },
    ]);
    expect(trend).toMatchObject({ schema: 'embedkit.map-trend.v1', pointCount: 3, comparableTransitions: 2 });
    expect(trend.points[1].deltas).toMatchObject({ flash: 0x24, ram: 4, code: 0x20, rwData: 4 });
    expect(trend.points[2].deltas.code).toBe(-0x10);
    expect(mapTrendCsv(trend)).toContain('"flash_delta"');
  });

  it('breaks the trend when formats or evidence are not comparable', () => {
    const trend = buildMapTrend([
      { version: 'known', fileName: 'known.map', analysis: gnu(0x100, 0x20) },
      { version: 'unknown', fileName: 'unknown.map', analysis: analyzeMap('custom report') },
    ]);
    expect(trend.comparableTransitions).toBe(0);
    expect(trend.points[1].deltas.flash).toBeNull();
    expect(trend.warnings.join(' ')).toContain('未知 MAP 格式');
  });

  it('validates version count and stable labels', () => {
    expect(() => buildMapTrend([])).toThrow('至少需要 2');
    const analysis = gnu(1, 1);
    expect(() => buildMapTrend([{ version: 'v1', fileName: 'a', analysis }, { version: 'v1', fileName: 'b', analysis }])).toThrow('版本名称重复');
  });
});

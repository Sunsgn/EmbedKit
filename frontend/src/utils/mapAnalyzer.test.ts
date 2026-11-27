import { describe, expect, it } from 'vitest';
import { analyzeMap, normalizeMapModuleName } from './mapAnalyzer';

describe('MAP module identity normalization', () => {
  it('canonicalizes archive-member spellings used by GNU, Arm/Keil and IAR reports', () => {
    expect(normalizeMapModuleName('/build/libdrivers.a(uart.o)')).toBe('libdrivers.a(uart.o)');
    expect(normalizeMapModuleName('C:\\build\\uart.o(libdrivers.a)')).toBe('libdrivers.a(uart.o)');
    expect(normalizeMapModuleName('libdrivers.a:uart.o')).toBe('libdrivers.a(uart.o)');
    expect(normalizeMapModuleName('libdrivers.a[uart.o]')).toBe('libdrivers.a(uart.o)');
  });

  it('aggregates equivalent archive members instead of reporting duplicate modules', () => {
    const result = analyzeMap('GNU ld\nMemory Configuration\nFLASH 0x08000000 0x1000 xr\nLinker script and memory map\n.text 0x08000000 0x20\n .text.uart 0x08000000 0x10 /a/libdrivers.a(uart.o)\n .text.uart2 0x08000010 0x10 C:\\b\\uart.o(libdrivers.a)');
    expect(result.modules).toMatchObject([{ name: 'libdrivers.a(uart.o)', code: 32, total: 32 }]);
  });
});

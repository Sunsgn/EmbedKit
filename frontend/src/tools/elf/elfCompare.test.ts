import { describe, expect, it } from 'vitest';
import type { ElfAnalysis } from '../../services/elfAgent';
import { compareElfAnalyses, elfSectionComparisonCsv, elfSymbolComparisonCsv } from './elfCompare';

const analysis = (sections: ElfAnalysis['sections'], patch: Partial<ElfAnalysis> = {}): ElfAnalysis => ({ analysisId: 'a', expiresAt: '', format: 'ELF', bits: 32, byteOrder: 'little', type: 'EXEC', machine: 'Arm', machineId: 40, entry: '0x0', fileSize: 1, sections, segments: [], symbolCount: 0, namedSymbolCount: 0, hasSymbols: false, symbolPreview: [], dwarfSections: [], hasDwarf: false, dwarfVersions: [], dwarfLineUnits: 0, dwarfLineCount: 0, hasSourceLines: false, warnings: [], ...patch });
const section = (index: number, name: string, size: number, type = 'PROGBITS', flags = 'AX') => ({ index, name, type, flags, address: '0x0', offset: 0, size, entrySize: 0, link: 0 });

describe('ELF section comparison', () => {
  it('compares real section identities and exports deltas', () => {
    const result = compareElfAnalyses(analysis([section(1, '.text', 100), section(2, '.data', 20)]), analysis([section(1, '.text', 112), section(2, '.bss', 30, 'NOBITS', 'WA')]));
    expect(result).toMatchObject({ compatible: true, summary: { baselineBytes: 120, currentBytes: 142, deltaBytes: 22, added: 1, removed: 1, changed: 1 } });
    expect(result.rows.map(item => [item.name, item.status, item.delta])).toEqual([['.bss', 'added', null], ['.data', 'removed', null], ['.text', 'changed', 12]]);
    expect(elfSectionComparisonCsv(result)).toContain('".text","changed","100","112","12"');
  });
  it('refuses architecture changes and duplicate section names', () => {
    expect(compareElfAnalyses(analysis([]), analysis([], { machineId: 243, machine: 'RISC-V' }))).toMatchObject({ compatible: false, incompatibilities: ['目标架构不同'] });
    const duplicate = analysis([section(1, '.text', 1), section(2, '.text', 2)]);
    expect(compareElfAnalyses(duplicate, analysis([]))).toMatchObject({ compatible: false, incompatibilities: [expect.stringContaining('重名节区')] });
  });
  it('exports complete symbol delta evidence', () => {
    const csv = elfSymbolComparisonCsv({ schema: 'embedkit.elf-symbol-comparison.v1', version: 1, compatible: true, baselineIdentity: 'Arm', currentIdentity: 'Arm', incompatibilities: [], rowsComplete: true, rows: [{ name: 'main', type: 'FUNC', binding: 'GLOBAL', visibility: 'DEFAULT', sectionName: '.text', status: 'changed', baselineSize: 10, currentSize: 12, delta: 2, baselineAddress: '0x1000', currentAddress: '0x1010' }], summary: null, ambiguous: { baseline: [], current: [] }, boundary: '' });
    expect(csv).toContain('"main","FUNC","GLOBAL","DEFAULT",".text","changed","10","12","2","0x1000","0x1010"');
  });
});

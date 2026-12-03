import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import ElfTool from './ElfTool';
import { analyzeSelectedElf, compareElfAnalysisSymbols, lookupElfAddress } from '../../services/elfAgent';
import { revokeLocalPath, selectLocalFile } from '../../services/localFiles';

vi.mock('../../services/elfAgent', () => ({ analyzeSelectedElf: vi.fn(), compareElfAnalysisSymbols: vi.fn(), lookupElfAddress: vi.fn() }));
vi.mock('../../services/localFiles', () => ({ revokeLocalPath: vi.fn(), selectLocalFile: vi.fn() }));

describe('ElfTool real artifact workflow', () => {
  const renderTool = (entry = '/toolbox/elf') => render(<MemoryRouter initialEntries={[entry]}><ElfTool /></MemoryRouter>);
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(selectLocalFile).mockResolvedValue({ cancelled: false, kind: 'file', name: 'app.axf', path: 'D:\\build\\app.axf', selectionId: 'selection-1' });
    vi.mocked(revokeLocalPath).mockResolvedValue({ revoked: true });
    vi.mocked(analyzeSelectedElf).mockResolvedValue({ analysisId: 'analysis-1', expiresAt: '2026-10-10T12:00:00.000Z', format: 'ELF', bits: 32, byteOrder: 'little', type: 'EXEC', machine: 'Arm', machineId: 40, entry: '0x8000101', fileSize: 4096, sections: [{ index: 1, name: '.text', type: 'PROGBITS', flags: '0x6', address: '0x8000000', offset: 256, size: 1024, entrySize: 0, link: 0 }], segments: [{ index: 0, type: 'LOAD', flags: 5, offset: '0x100', virtualAddress: '0x8000000', physicalAddress: '0x8000000', fileSize: 1024, memorySize: 1024 }], symbolCount: 12, namedSymbolCount: 8, hasSymbols: true, symbolPreview: [{ table: '.symtab', index: 1, name: 'main', address: '0x8000101', normalizedAddress: '0x8000100', size: 16, binding: 'GLOBAL', type: 'FUNC', visibility: 'DEFAULT', sectionIndex: 1, sectionName: '.text' }], dwarfSections: ['.debug_line'], hasDwarf: true, dwarfVersions: [4], dwarfLineUnits: 1, dwarfLineCount: 1, hasSourceLines: true, warnings: [] });
    vi.mocked(lookupElfAddress).mockResolvedValue({ requestedAddress: '0x8000101', normalizedAddress: '0x8000100', thumbBitCleared: true, match: 'exact-symbol', confidence: 'high', symbol: { table: '.symtab', index: 1, name: 'main', address: '0x8000101', normalizedAddress: '0x8000100', size: 16, binding: 'GLOBAL', type: 'FUNC', visibility: 'DEFAULT', sectionIndex: 1, sectionName: '.text', offset: '0x0' }, section: { index: 1, name: '.text', address: '0x8000000', size: 1024, offset: '0x100' }, source: { file: 'src/main.c', line: 42, column: 3, address: '0x8000100' }, note: '由 DWARF 行表定位到源码' });
    vi.mocked(compareElfAnalysisSymbols).mockResolvedValue({ schema: 'embedkit.elf-symbol-comparison.v1', version: 1, compatible: true, baselineIdentity: '32-bit Arm', currentIdentity: '32-bit Arm', incompatibilities: [], rowsComplete: true, rows: [{ name: 'main', type: 'FUNC', binding: 'GLOBAL', visibility: 'DEFAULT', sectionName: '.text', status: 'changed', baselineSize: 12, currentSize: 16, delta: 4, baselineAddress: '0x8000100', currentAddress: '0x8000100' }], summary: { baselineComparable: 1, currentComparable: 1, baselineUnique: 1, currentUnique: 1, compared: 1, baselineBytes: 12, currentBytes: 16, deltaBytes: 4, added: 0, removed: 0, changed: 1, unchanged: 0, returnedRows: 1, totalChangedRows: 1 }, ambiguous: { baseline: [], current: [], baselineCount: 0, currentCount: 0 }, boundary: '完整比较' });
  });

  it('selects, analyzes, displays evidence, and revokes the file token', async () => {
    renderTool();
    fireEvent.click(screen.getByRole('button', { name: '选择 ELF / AXF / OUT' }));

    await waitFor(() => expect(analyzeSelectedElf).toHaveBeenCalledWith('selection-1'));
    await waitFor(() => expect(revokeLocalPath).toHaveBeenCalledWith('selection-1'));
    expect(screen.getByText('Arm (40)')).toBeVisible();
    expect(screen.getAllByText('.text').length).toBeGreaterThan(0);
    expect(screen.getByText('1 条源码行')).toBeVisible();
    expect(screen.getByText('main')).toBeVisible();
    expect(screen.getByRole('button', { name: '导出 JSON' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: '定位地址' }));
    await waitFor(() => expect(lookupElfAddress).toHaveBeenCalledWith('analysis-1', '0x8000101'));
    expect(screen.getByText('main + 0x0')).toBeVisible();
    expect(screen.getByText('0x8000100（已清除 Thumb 位）')).toBeVisible();
    expect(screen.getByText('src/main.c:42:3')).toBeVisible();
  });

  it('keeps the workspace unchanged when selection is cancelled', async () => {
    vi.mocked(selectLocalFile).mockResolvedValue({ cancelled: true, kind: 'file' });
    renderTool();
    fireEvent.click(screen.getByRole('button', { name: '选择 ELF / AXF / OUT' }));
    await waitFor(() => expect(selectLocalFile).toHaveBeenCalled());
    expect(analyzeSelectedElf).not.toHaveBeenCalled();
  });

  it('symbolicates a bounded address list with per-address evidence', async () => {
    renderTool();
    fireEvent.click(screen.getByRole('button', { name: '选择 ELF / AXF / OUT' }));
    await screen.findByText('Arm (40)');
    fireEvent.change(screen.getByLabelText('ELF 批量地址清单'), { target: { value: 'PC 0x08000101\nLR 0x08000201' } });
    fireEvent.click(screen.getByRole('button', { name: '批量定位' }));
    await waitFor(() => expect(lookupElfAddress).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/完成：2 成功/)).toBeVisible();
    expect(screen.getAllByText('resolved')).toHaveLength(2);
    expect(screen.getByRole('button', { name: '导出 CSV' })).toBeEnabled();
  });

  it('preserves a HardFault address passed through the independent tool route', async () => {
    renderTool('/toolbox/elf?address=0x0800ABCD&source=hardfault');
    fireEvent.click(screen.getByRole('button', { name: '选择 ELF / AXF / OUT' }));
    await waitFor(() => expect(analyzeSelectedElf).toHaveBeenCalled());
    expect(screen.getByPlaceholderText('例如 0x08000108')).toHaveValue('0x0800ABCD');
  });

  it('automatically consumes and revokes an authorized build artifact token', async () => {
    render(<MemoryRouter initialEntries={[{ pathname: '/toolbox/elf', state: { selectionId: 'build-selection', fileName: 'firmware.axf', source: 'build-artifact', buildId: 'build-1', artifactIndex: 0, artifactType: 'axf', size: 4096, modifiedAt: '2026-10-12T00:00:00.000Z' } }]}><ElfTool /></MemoryRouter>);
    await waitFor(() => expect(analyzeSelectedElf).toHaveBeenCalledWith('build-selection'));
    await waitFor(() => expect(revokeLocalPath).toHaveBeenCalledWith('build-selection'));
    expect(await screen.findByText('firmware.axf')).toBeVisible();
    expect(screen.getByText('Arm (40)')).toBeVisible();
    expect(screen.getByText('当前产物已记录')).toBeVisible();
  });

  it('compares two authorized ELF files and preserves the last valid baseline after a failed replacement', async () => {
    const current = vi.mocked(analyzeSelectedElf).getMockImplementation();
    renderTool();
    fireEvent.click(screen.getByRole('button', { name: '选择 ELF / AXF / OUT' }));
    await screen.findByText('Arm (40)');

    vi.mocked(selectLocalFile).mockResolvedValueOnce({ cancelled: false, kind: 'file', name: 'baseline.axf', path: 'D:\\build\\baseline.axf', selectionId: 'selection-baseline' });
    vi.mocked(analyzeSelectedElf).mockResolvedValueOnce({ ...(await current!('selection-1')), analysisId: 'analysis-baseline', sections: [{ index: 1, name: '.text', type: 'PROGBITS', flags: '0x6', address: '0x8000000', offset: 256, size: 900, entrySize: 0, link: 0 }] });
    fireEvent.click(screen.getByRole('button', { name: '选择比较基线' }));

    expect(await screen.findByText('ELF 节区版本比较')).toBeVisible();
    expect(screen.getByText('基线：baseline.axf · 当前：app.axf')).toBeVisible();
    expect(screen.getByText('+124 B')).toBeVisible();
    expect(screen.getByRole('button', { name: '导出比较 CSV' })).toBeEnabled();
    expect(await screen.findByText('完整符号表版本比较')).toBeVisible();
    await waitFor(() => expect(compareElfAnalysisSymbols).toHaveBeenCalledWith('analysis-1', 'analysis-baseline'));
    expect(screen.getByRole('button', { name: '导出符号 CSV' })).toBeEnabled();
    await waitFor(() => expect(revokeLocalPath).toHaveBeenCalledWith('selection-baseline'));

    vi.mocked(selectLocalFile).mockResolvedValueOnce({ cancelled: false, kind: 'file', name: 'broken.axf', path: 'D:\\build\\broken.axf', selectionId: 'selection-broken' });
    vi.mocked(analyzeSelectedElf).mockRejectedValueOnce(new Error('ELF 文件损坏'));
    fireEvent.click(screen.getByRole('button', { name: '选择比较基线' }));

    expect(await screen.findByText('ELF 文件损坏')).toBeVisible();
    expect(screen.getByText('基线：baseline.axf · 当前：app.axf')).toBeVisible();
    await waitFor(() => expect(revokeLocalPath).toHaveBeenCalledWith('selection-broken'));
  });
});

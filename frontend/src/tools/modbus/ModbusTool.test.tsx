import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import * as browserDownload from '../../services/browserDownload';
import * as documentAdapter from './documentRegisterMap';
import ModbusTool from './ModbusTool';

vi.mock('./documentRegisterMap', async () => {
  const actual = await vi.importActual<typeof import('./documentRegisterMap')>('./documentRegisterMap');
  return { ...actual, extractModbusRegisterDocument: vi.fn() };
});

describe('ModbusTool protocol-table workflow', () => {
  it('decodes a real response using a pasted vendor register table', () => {
    render(<ModbusTool />);
    fireEvent.click(screen.getByRole('button', { name: 'Modbus TCP' }));
    fireEvent.change(screen.getByPlaceholderText(/厂家 PDF/), { target: { value: '名称,区域,地址,类型,倍率,单位\n温度,03,40001,i16,0.1,℃' } });
    fireEvent.change(screen.getByPlaceholderText(/粘贴串口/), { target: { value: '00 01 00 00 00 07 01 03 04 FF 9C 00 00' } });

    expect(screen.getByText(/已载入/)).toBeVisible();
    expect(screen.getAllByText('温度')).toHaveLength(2);
    expect(screen.getByText('-100')).toBeVisible();
    expect(screen.getByText('-10')).toBeVisible();
    expect(screen.getAllByText('℃')).toHaveLength(2);
    expect(screen.getByRole('button', { name: /导出 CSV/ })).toBeEnabled();
  });

  it('lets users map non-standard columns copied from a manufacturer document', () => {
    render(<ModbusTool />);
    fireEvent.change(screen.getByPlaceholderText(/厂家 PDF/), { target: { value: '项目说明 | 编号 | 格式 | 量纲\n出口温度 | 40001 | int16 | ℃' } });
    expect(screen.getByText(/置信度/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '调整列映射' }));
    fireEvent.change(screen.getByLabelText('映射名称列'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('映射地址列'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('映射数据类型列'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('映射单位列'), { target: { value: '3' } });

    expect(screen.getByText(/已载入/)).toBeVisible();
  });

  it('extracts a local document and waits for the user to choose a table', async () => {
    const download = vi.spyOn(browserDownload, 'downloadBrowserText').mockReturnValue({ fileName: 'model.json' });
    vi.mocked(documentAdapter.extractModbusRegisterDocument).mockResolvedValue({
      extraction: { schema: 'embedkit.document-extraction', version: 1, fileName: 'meter.docx', kind: 'docx', fileBytes: 100, extractedAt: '2026-11-26T00:00:00.000Z', text: '', units: 2, unitLabel: '段落/表格行', warnings: [] },
      candidates: [{ id: 'docx-table-1', label: 'DOCX 表格 1', source: '名称\t地址\t类型\n温度\t40001\ti16', locations: ['DOCX 表格 1 行 1'], preview: { headers: ['名称', '地址', '类型'], rows: [['温度', '40001', 'i16']], suggestedMapping: { name: 0, address: 1, type: 2 }, matchedColumns: 3, confidence: 'high', separator: 'tab' }, error: '' }],
      warnings: [],
    });
    render(<ModbusTool />);
    fireEvent.change(screen.getByLabelText('导入 Modbus 协议表'), { target: { files: [new File(['docx'], 'meter.docx')] } });
    expect(await screen.findByText(/请选择实际寄存器表/)).toBeVisible();
    expect(screen.queryByText(/已载入/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /DOCX 表格 1/ }));
    expect(screen.getByText(/已载入/)).toBeVisible();
    expect(screen.getAllByText('温度').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: '导出寄存器模型 JSON' }));
    expect(JSON.parse(download.mock.calls[0][0])).toMatchObject({ schema: 'embedkit.modbus-register-model', version: 1, source: { fileName: 'meter.docx', candidateId: 'docx-table-1', locations: ['DOCX 表格 1 行 1'] }, definitions: [{ name: '温度', address: 0 }] });
  });
});

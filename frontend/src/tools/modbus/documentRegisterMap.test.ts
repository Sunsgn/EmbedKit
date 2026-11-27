import { describe, expect, it } from 'vitest';
import { registerTableCandidatesFromDocument } from './documentRegisterMap';
import type { DocumentExtractionResult } from '../frame/documentExtraction';

const extraction = (kind: DocumentExtractionResult['kind'], text: string): DocumentExtractionResult => ({ schema: 'embedkit.document-extraction', version: 1, fileName: `registers.${kind}`, kind, fileBytes: text.length, extractedAt: '2026-11-26T00:00:00.000Z', text, units: 1, unitLabel: kind === 'pdf' ? '页' : kind === 'docx' ? '段落/表格行' : '工作表行', warnings: [] });

describe('Modbus document register-table adapter', () => {
  it('groups DOCX tables while excluding unrelated paragraphs', () => {
    const result = registerTableCandidatesFromDocument(extraction('docx', `[[来源:DOCX 段落 1]]\n设备说明\n[[来源:DOCX 表格 2 行 1]]\n名称\t地址\t类型\n[[来源:DOCX 表格 2 行 2]]\n温度\t40001\ti16`));
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({ id: 'docx-table-2', label: 'DOCX 表格 2', error: '', preview: { matchedColumns: 3 } });
    expect(result.candidates[0].source).not.toContain('设备说明');
  });

  it('keeps separate XLSX sheets and exposes unusable regions instead of guessing', () => {
    const result = registerTableCandidatesFromDocument(extraction('xlsx', `[[来源:XLSX 工作表 A 行 1]]\n名称\t地址\n[[来源:XLSX 工作表 A 行 2]]\n状态\t40001\n[[来源:XLSX 工作表 Notes 行 1]]\n说明`));
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates[0].preview?.confidence).toBe('medium');
    expect(result.candidates[1].preview).toBeNull();
    expect(result.candidates[1].error).toContain('至少需要');
  });
});

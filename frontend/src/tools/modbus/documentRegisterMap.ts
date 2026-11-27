import { extractProtocolDocumentFile, type DocumentExtractionResult } from '../frame/documentExtraction';
import { previewRegisterMap, type RegisterMapPreview } from './registerMap';

export const MODBUS_DOCUMENT_CANDIDATE_LIMIT = 200;

export interface ModbusDocumentTableCandidate {
  id: string;
  label: string;
  source: string;
  locations: string[];
  preview: RegisterMapPreview | null;
  error: string;
}

export interface ModbusDocumentImport {
  extraction: DocumentExtractionResult;
  candidates: ModbusDocumentTableCandidate[];
  warnings: string[];
}

function groupKey(location: string) {
  const docx = location.match(/^DOCX 表格 (\d+) 行 /); if (docx) return { id: `docx-table-${docx[1]}`, label: `DOCX 表格 ${docx[1]}` };
  const xlsx = location.match(/^XLSX 工作表 (.+?) 行 /); if (xlsx) return { id: `xlsx-sheet-${xlsx[1]}`, label: `XLSX 工作表 ${xlsx[1]}` };
  const pdf = location.match(/^PDF 第 (\d+) 页$/); if (pdf) return { id: `pdf-page-${pdf[1]}`, label: `PDF 第 ${pdf[1]} 页` };
  return null;
}

export function registerTableCandidatesFromDocument(extraction: DocumentExtractionResult) {
  const groups = new Map<string, { label: string; rows: string[]; locations: Set<string> }>();
  let location = '';
  for (const raw of extraction.text.split(/\r?\n/)) {
    const marker = raw.match(/^\[\[来源:(.+)\]\]$/);
    if (marker) { location = marker[1]; continue; }
    if (!raw.trim()) continue;
    const group = groupKey(location); if (!group) continue;
    const current = groups.get(group.id) ?? { label: group.label, rows: [], locations: new Set<string>() };
    current.rows.push(raw); current.locations.add(location); groups.set(group.id, current);
  }
  const warnings: string[] = [];
  if (groups.size > MODBUS_DOCUMENT_CANDIDATE_LIMIT) warnings.push(`文档包含 ${groups.size} 个候选区域，仅展示前 ${MODBUS_DOCUMENT_CANDIDATE_LIMIT} 个；请缩小文档后重试`);
  const candidates = [...groups.entries()].slice(0, MODBUS_DOCUMENT_CANDIDATE_LIMIT).map(([id, group]): ModbusDocumentTableCandidate => {
    const source = group.rows.join('\n');
    try { return { id, label: group.label, source, locations: [...group.locations], preview: previewRegisterMap(source), error: '' }; }
    catch (reason) { return { id, label: group.label, source, locations: [...group.locations], preview: null, error: reason instanceof Error ? reason.message : String(reason) }; }
  });
  return { candidates, warnings };
}

export async function extractModbusRegisterDocument(file: File, progress?: (message: string) => void, signal?: AbortSignal): Promise<ModbusDocumentImport> {
  const extraction = await extractProtocolDocumentFile(file, progress, signal), grouped = registerTableCandidatesFromDocument(extraction);
  if (!grouped.candidates.length) throw new Error('文档中没有找到可选择的表格或工作表；扫描 PDF 请先 OCR，普通 PDF 可复制表格后粘贴');
  return { extraction, candidates: grouped.candidates, warnings: [...extraction.warnings, ...grouped.warnings] };
}

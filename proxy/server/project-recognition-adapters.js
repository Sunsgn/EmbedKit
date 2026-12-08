import { readFile } from 'node:fs/promises';

export const PROJECT_RECOGNITION_RULE_VERSION = 2;
export const PROJECT_RECOGNITION_LIMITS = Object.freeze({ maxAnalysisFiles: 200, maxTextFileBytes: 8 * 1024 * 1024, maxBomRows: 100_000, maxWarnings: 50 });

const countMatches = (text, expression) => (text.match(expression) || Array()).length;
const normalizePath = value => value.replace(/\\/g, '/');
const bomNamePattern = /(?:^|[-_.\s])(bom|物料清单)(?:[-_.\s]|$)/i;

function result(adapter, input, status, kind, summary, warnings = Array()) {
  return { adapterId: adapter.id, adapterVersion: adapter.version, path: normalizePath(input.relativePath), status, kind, summary, warnings: warnings.slice(0, PROJECT_RECOGNITION_LIMITS.maxWarnings) };
}

async function readBoundedText(input) {
  if (input.byteLength > PROJECT_RECOGNITION_LIMITS.maxTextFileBytes) throw Object.assign(new Error(`文件超过 ${PROJECT_RECOGNITION_LIMITS.maxTextFileBytes} 字节解析上限`), { code: 'FILE_TOO_LARGE' });
  return readFile(input.absolutePath, 'utf8');
}

function splitDelimitedLine(line, delimiter) {
  const cells = Array(); let value = ''; let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"' && quoted && line[index + 1] === '"') { value += '"'; index += 1; }
    else if (character === '"') quoted = !quoted;
    else if (character === delimiter && !quoted) { cells.push(value.trim()); value = ''; }
    else value += character;
  }
  cells.push(value.trim());
  return cells;
}

const headerKinds = Object.freeze({
  reference: ['reference', 'designator', 'refdes', 'ref', '位号'],
  partNumber: ['mpn', 'part number', 'partnumber', 'manufacturer part number', '制造商料号', '型号'],
  quantity: ['quantity', 'qty', '数量'],
  footprint: ['footprint', 'package', '封装'],
  manufacturer: ['manufacturer', '厂商', '制造商'],
  description: ['description', '描述'],
});

function classifyHeaders(headers) {
  const normalized = headers.map(value => value.trim().toLowerCase());
  return Object.fromEntries(Object.entries(headerKinds).map(([kind, aliases]) => [kind, normalized.findIndex(header => aliases.includes(header))]).filter(([, index]) => index >= 0));
}

function parseCsvBom(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim());
  if (!lines.length) return { matched: false };
  const delimiter = [',', ';', '\t'].sort((left, right) => countMatches(lines[0], new RegExp(right === '\t' ? '\\t' : `\\${right}`, 'g')) - countMatches(lines[0], new RegExp(left === '\t' ? '\\t' : `\\${left}`, 'g')))[0];
  const headers = splitDelimitedLine(lines[0], delimiter), columns = classifyHeaders(headers);
  if (!('reference' in columns) || (!('partNumber' in columns) && !('quantity' in columns))) return { matched: false, headers };
  const rows = lines.slice(1, PROJECT_RECOGNITION_LIMITS.maxBomRows + 1).map(line => splitDelimitedLine(line, delimiter));
  const references = new Set(), duplicates = new Set(); let missingReference = 0, missingPartNumber = 0, invalidQuantity = 0;
  for (const row of rows) {
    const reference = row[columns.reference]?.trim() || '';
    if (!reference) missingReference += 1;
    else for (const item of reference.split(/[,\s]+/).filter(Boolean)) { if (references.has(item)) duplicates.add(item); references.add(item); }
    if ('partNumber' in columns && !row[columns.partNumber]?.trim()) missingPartNumber += 1;
    if ('quantity' in columns) { const quantity = Number(row[columns.quantity]); if (!Number.isFinite(quantity) || quantity <= 0) invalidQuantity += 1; }
  }
  return { matched: true, headers, columns: Object.keys(columns), rowCount: rows.length, truncated: lines.length - 1 > PROJECT_RECOGNITION_LIMITS.maxBomRows, referenceCount: references.size, duplicateReferenceCount: duplicates.size, missingReference, missingPartNumber, invalidQuantity };
}

const kicadAdapter = Object.freeze({
  id: 'eda.kicad', version: '1.0.0', displayName: 'KiCad', extensions: ['.kicad_pro', '.kicad_sch', '.kicad_pcb'],
  async inspect(input, options = {}) {
    if (!this.extensions.includes(input.extension)) return null;
    const recognition = [{ category: 'projectTypes', value: '电子硬件 / EDA 工程', confidence: 'high', detail: '发现 KiCad 工程或设计文件' }, { category: 'edaTools', value: 'KiCad', confidence: 'high', detail: `发现 ${input.extension} 文件` }];
    if (options.analyze === false) return { category: 'design', recognition };
    try {
      const text = await readBoundedText(input);
      let summary;
      if (input.extension === '.kicad_pcb') summary = { format: 'kicad-pcb', footprintCount: countMatches(text, /\(footprint(?:\s|\))/g), segmentCount: countMatches(text, /\(segment(?:\s|\))/g), viaCount: countMatches(text, /\(via(?:\s|\))/g), edgePrimitiveCount: countMatches(text, /\(layer\s+"Edge\.Cuts"\)/g) };
      else if (input.extension === '.kicad_sch') summary = { format: 'kicad-schematic', symbolCount: countMatches(text, /\(symbol\s/g), wireCount: countMatches(text, /\(wire\s/g), labelCount: countMatches(text, /\((?:label|global_label|hierarchical_label)\s/g) };
      else { const parsed = JSON.parse(text); summary = { format: 'kicad-project', topLevelKeyCount: parsed && typeof parsed === 'object' ? Object.keys(parsed).length : 0 }; }
      return { category: 'design', recognition, analysis: result(this, input, 'PASS', summary.format, summary) };
    } catch (error) {
      return { category: 'design', recognition, analysis: result(this, input, 'FAIL', input.extension.slice(1), {}, [String(error.message || error).slice(0, 300)]) };
    }
  },
});

const altiumAdapter = Object.freeze({
  id: 'eda.altium', version: '1.0.0', displayName: 'Altium Designer', extensions: ['.prjpcb', '.schdoc', '.pcbdoc'],
  async inspect(input, options = {}) {
    if (!this.extensions.includes(input.extension)) return null;
    const recognition = [{ category: 'projectTypes', value: '电子硬件 / EDA 工程', confidence: 'high', detail: '发现 Altium 工程或设计文件' }, { category: 'edaTools', value: 'Altium Designer', confidence: 'high', detail: `发现 ${input.extension} 文件` }];
    return { category: 'design', recognition, ...(options.analyze === false ? {} : { analysis: result(this, input, 'UNAVAILABLE', input.extension.slice(1), { byteLength: input.byteLength }, ['已识别 Altium 文件；当前未启用可靠的复合二进制内容解析器']) }) };
  },
});

const bomAdapter = Object.freeze({
  id: 'artifact.bom-tabular', version: '1.0.0', displayName: '表格 BOM', extensions: ['.csv', '.xlsx', '.xls'],
  async inspect(input, options = {}) {
    if (!this.extensions.includes(input.extension)) return null;
    const namedBom = bomNamePattern.test(input.name.slice(0, -input.extension.length));
    if (options.analyze === false) return namedBom ? { category: 'bom', recognition: [{ category: 'projectTypes', value: '电子硬件 / EDA 工程', confidence: 'medium', detail: '发现 BOM 物料清单' }, { category: 'designArtifacts', value: 'BOM', confidence: 'medium', detail: '文件名符合 BOM 特征，内容未进入有界分析范围' }] } : null;
    if (input.extension !== '.csv') {
      if (!namedBom) return null;
      const recognition = [{ category: 'projectTypes', value: '电子硬件 / EDA 工程', confidence: 'medium', detail: '发现 BOM 物料清单' }, { category: 'designArtifacts', value: 'BOM', confidence: 'medium', detail: '文件名符合 BOM 特征，内容待解析器验证' }];
      return { category: 'bom', recognition, analysis: result(this, input, 'UNAVAILABLE', 'bom-workbook', { byteLength: input.byteLength }, ['当前版本未启用 XLS/XLSX 内容解析器；未把文件名识别冒充为内容验证']) };
    }
    try {
      const parsed = parseCsvBom(await readBoundedText(input));
      if (!parsed.matched && !namedBom) return null;
      const verified = parsed.matched;
      const recognition = [{ category: 'projectTypes', value: '电子硬件 / EDA 工程', confidence: verified ? 'high' : 'medium', detail: verified ? 'CSV 表头符合 BOM 结构' : '文件名符合 BOM 特征' }, { category: 'designArtifacts', value: 'BOM', confidence: verified ? 'high' : 'medium', detail: verified ? '已验证位号及型号或数量列' : 'CSV 内容未识别出完整 BOM 表头' }];
      const { headers = Array(), columns = Array(), ...boundedSummary } = parsed;
      const summary = { ...boundedSummary, headerCount: headers.length, detectedColumns: columns.join(',') };
      return { category: 'bom', recognition, analysis: result(this, input, verified ? 'PASS' : 'FAIL', 'bom-csv', summary, verified ? Array() : ['缺少可识别的 BOM 表头']) };
    } catch (error) {
      if (!namedBom) return null;
      return { category: 'bom', recognition: [{ category: 'designArtifacts', value: 'BOM', confidence: 'low', detail: '文件名符合 BOM 特征但解析失败' }], analysis: result(this, input, 'FAIL', 'bom-csv', {}, [String(error.message || error).slice(0, 300)]) };
    }
  },
});

export function createRecognitionAdapterRegistry(adapters = [kicadAdapter, altiumAdapter, bomAdapter]) {
  const ids = new Set();
  for (const adapter of adapters) {
    if (!adapter || typeof adapter.id !== 'string' || typeof adapter.version !== 'string' || typeof adapter.inspect !== 'function' || ids.has(adapter.id)) throw new Error('Invalid or duplicate project recognition adapter');
    ids.add(adapter.id);
  }
  const frozen = Object.freeze([...adapters]);
  const supportedExtensions = new Set(frozen.flatMap(adapter => adapter.extensions || Array()));
  return Object.freeze({
    versions: Object.freeze(Object.fromEntries(frozen.map(adapter => [adapter.id, adapter.version]))),
    supports(extension) { return supportedExtensions.has(extension); },
    async inspect(input, options) { for (const adapter of frozen) { const inspected = await adapter.inspect(input, options); if (inspected) return inspected; } return null; },
  });
}

export const projectRecognitionAdapters = createRecognitionAdapterRegistry();

import { analyzeCanFrame as analyzeClassicCanFrame } from '../../utils/embeddedTools';

export const analyzeCanFrame = analyzeClassicCanFrame;

export const CAN_SCHEDULE_MAX_BYTES = 1024 * 1024;
export const CAN_SCHEDULE_MAX_MESSAGES = 1000;

export interface CanScheduleMessage {
  sourceLine: number;
  name: string;
  id: string;
  extended: boolean;
  dlc: number;
  periodMs: number;
}

export interface CanScheduleDiagnostic {
  sourceLine: number;
  message: string;
}

export interface CanScheduleParseResult {
  messages: CanScheduleMessage[];
  diagnostics: CanScheduleDiagnostic[];
  ignoredLines: number;
}

export interface CanScheduleMessageAnalysis extends CanScheduleMessage {
  idHex: string;
  baseBits: number;
  worstCaseBits: number;
  averageLoadPercent: number;
  windowReleases: number;
  windowLoadPercent: number;
}

export interface CanScheduleAnalysis {
  schema: 'embedkit.can-schedule-analysis';
  version: 1;
  bitRate: number;
  windowMs: number;
  messageCount: number;
  averageLoadPercent: number;
  synchronizedWindowLoadPercent: number;
  synchronizedBurstDurationUs: number;
  risk: 'low' | 'moderate' | 'high' | 'critical' | 'overload';
  messages: CanScheduleMessageAnalysis[];
  notes: string[];
}

const headerAliases: Record<string, string[]> = {
  name: ['name', 'message', '名称', '报文', '报文名称'],
  id: ['id', 'can_id', 'canid', 'can id', '标识符'],
  format: ['format', 'frame_format', 'type', '格式', '帧格式'],
  dlc: ['dlc', 'length', 'bytes', '长度', '字节数'],
  period: ['period_ms', 'period', 'cycle_ms', '周期', '周期ms', '周期_ms'],
};

function splitCsvLine(line: string) {
  const columns: string[] = [];
  let value = '', quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') { value += '"'; index += 1; }
      else quoted = !quoted;
    } else if (character === ',' && !quoted) { columns.push(value.trim()); value = ''; }
    else value += character;
  }
  if (quoted) throw new Error('CSV 引号没有闭合');
  columns.push(value.trim());
  return columns;
}

function headerIndex(headers: string[], field: keyof typeof headerAliases) {
  return headers.findIndex(header => headerAliases[field].includes(header.trim().toLowerCase()));
}

function frameFormat(value: string) {
  const normalized = value.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (['standard', 'std', '11', '11bit', '标准', '标准帧'].includes(normalized)) return false;
  if (['extended', 'ext', '29', '29bit', '扩展', '扩展帧'].includes(normalized)) return true;
  throw new Error('帧格式必须是 standard/std/11 或 extended/ext/29');
}

export function parseCanScheduleCsv(source: string): CanScheduleParseResult {
  if (new Blob([source]).size > CAN_SCHEDULE_MAX_BYTES) throw new Error('报文清单超过 1 MiB 上限');
  const lines = source.replace(/^\uFEFF/, '').split(/\r?\n/), diagnostics: CanScheduleDiagnostic[] = [], messages: CanScheduleMessage[] = [];
  const headerLine = lines.findIndex(line => line.trim() && !line.trim().startsWith('#'));
  if (headerLine < 0) throw new Error('报文清单为空');
  const headers = splitCsvLine(lines[headerLine]), indexes = {
    name: headerIndex(headers, 'name'), id: headerIndex(headers, 'id'), format: headerIndex(headers, 'format'), dlc: headerIndex(headers, 'dlc'), period: headerIndex(headers, 'period'),
  };
  if (Object.values(indexes).some(index => index < 0)) throw new Error('CSV 表头必须包含 name、id、format、dlc、period_ms');
  let ignoredLines = headerLine + 1;
  for (let index = headerLine + 1; index < lines.length; index += 1) {
    const sourceLine = index + 1, line = lines[index];
    if (!line.trim() || line.trim().startsWith('#')) { ignoredLines += 1; continue; }
    if (messages.length >= CAN_SCHEDULE_MAX_MESSAGES) { diagnostics.push({ sourceLine, message: `超过 ${CAN_SCHEDULE_MAX_MESSAGES} 条上限，后续记录未处理` }); break; }
    try {
      const columns = splitCsvLine(line), name = columns[indexes.name]?.trim(), id = columns[indexes.id]?.trim(), extended = frameFormat(columns[indexes.format] ?? ''), dlc = Number(columns[indexes.dlc]), periodMs = Number(columns[indexes.period]);
      if (!name) throw new Error('报文名称为空');
      if (!Number.isInteger(dlc) || dlc < 0 || dlc > 8) throw new Error('经典 CAN DLC 必须是 0～8 的整数');
      if (!Number.isFinite(periodMs) || periodMs <= 0 || periodMs > 3_600_000) throw new Error('周期必须大于 0 且不超过 3,600,000 ms');
      analyzeClassicCanFrame(id, extended, '', 500_000);
      messages.push({ sourceLine, name: name.slice(0, 200), id, extended, dlc, periodMs });
    } catch (reason) {
      diagnostics.push({ sourceLine, message: reason instanceof Error ? reason.message : String(reason) });
    }
  }
  return { messages, diagnostics, ignoredLines };
}

function riskFor(load: number): CanScheduleAnalysis['risk'] {
  if (load >= 100) return 'overload';
  if (load >= 85) return 'critical';
  if (load >= 70) return 'high';
  if (load >= 50) return 'moderate';
  return 'low';
}

export function analyzeCanSchedule(messages: CanScheduleMessage[], bitRate: number, windowMs = 10): CanScheduleAnalysis {
  if (!messages.length) throw new Error('没有可分析的有效报文');
  if (messages.length > CAN_SCHEDULE_MAX_MESSAGES) throw new Error(`报文数量不能超过 ${CAN_SCHEDULE_MAX_MESSAGES} 条`);
  if (!Number.isFinite(bitRate) || bitRate < 1_000 || bitRate > 1_000_000) throw new Error('经典 CAN 波特率必须在 1,000～1,000,000 bit/s 之间');
  if (!Number.isFinite(windowMs) || windowMs <= 0 || windowMs > 60_000) throw new Error('突发分析窗口必须大于 0 且不超过 60,000 ms');
  const analyzed = messages.map(message => {
    const payload = Array(message.dlc).fill('00').join(' '), frame = analyzeClassicCanFrame(message.id, message.extended, payload, bitRate);
    const averageLoadPercent = frame.worstCaseBits / bitRate / (message.periodMs / 1000) * 100;
    const windowReleases = Math.ceil(windowMs / message.periodMs), windowLoadPercent = frame.worstCaseBits * windowReleases / bitRate / (windowMs / 1000) * 100;
    return { ...message, idHex: frame.idHex, baseBits: frame.baseBits, worstCaseBits: frame.worstCaseBits, averageLoadPercent, windowReleases, windowLoadPercent };
  }).sort((left, right) => right.averageLoadPercent - left.averageLoadPercent || left.sourceLine - right.sourceLine);
  const averageLoadPercent = analyzed.reduce((sum, item) => sum + item.averageLoadPercent, 0), synchronizedWindowLoadPercent = analyzed.reduce((sum, item) => sum + item.windowLoadPercent, 0);
  return {
    schema: 'embedkit.can-schedule-analysis', version: 1, bitRate, windowMs, messageCount: analyzed.length, averageLoadPercent, synchronizedWindowLoadPercent,
    synchronizedBurstDurationUs: analyzed.reduce((sum, item) => sum + item.worstCaseBits, 0) / bitRate * 1e6,
    risk: riskFor(averageLoadPercent), messages: analyzed,
    notes: [
      '结果使用经典 CAN 数据帧的理论最坏位填充长度，不代表实测总线波形。',
      '同步窗口假设各周期报文在窗口起点同时释放，是调度需求上界；未建模仲裁响应时间、错误帧、重发和时钟误差。',
      '负载等级是工程提示，不是任何 CAN 标准规定的合格阈值。',
    ],
  };
}

const csvCell = (value: string | number) => `"${String(value).replaceAll('"', '""')}"`;

export function canScheduleAnalysisCsv(analysis: CanScheduleAnalysis) {
  const rows = ['source_line,name,id,format,dlc,period_ms,worst_bits,average_load_percent,window_releases,window_load_percent'];
  for (const item of analysis.messages) rows.push([item.sourceLine, item.name, item.idHex, item.extended ? 'extended' : 'standard', item.dlc, item.periodMs, item.worstCaseBits, item.averageLoadPercent.toFixed(6), item.windowReleases, item.windowLoadPercent.toFixed(6)].map(csvCell).join(','));
  return rows.join('\n');
}

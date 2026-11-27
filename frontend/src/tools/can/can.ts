import { analyzeCanFrame as analyzeClassicCanFrame } from '../../utils/embeddedTools';

export const analyzeCanFrame = analyzeClassicCanFrame;
export const CAN_SCHEDULE_MAX_BYTES = 1024 * 1024;
export const CAN_SCHEDULE_MAX_MESSAGES = 1000;
const MAX_RTA_ITERATIONS = 100;

export interface CanScheduleMessage {
  sourceLine: number;
  name: string;
  id: string;
  extended: boolean;
  dlc: number;
  periodMs: number;
  deadlineMs: number;
  jitterMs: number;
  deadlineExplicit: boolean;
}
export interface CanScheduleDiagnostic { sourceLine: number; message: string }
export interface CanScheduleParseResult { messages: CanScheduleMessage[]; diagnostics: CanScheduleDiagnostic[]; ignoredLines: number }
export interface CanScheduleMessageAnalysis extends CanScheduleMessage {
  idValue: number;
  idHex: string;
  priority: number;
  baseBits: number;
  worstCaseBits: number;
  transmissionTimeUs: number;
  blockingTimeUs: number;
  interferenceTimeUs: number;
  responseTimeUs: number | null;
  worstLatencyUs: number | null;
  deadlineUs: number;
  schedulable: boolean;
  iterations: number;
  averageLoadPercent: number;
  windowReleases: number;
  windowLoadPercent: number;
}
export interface CanScheduleAnalysis {
  schema: 'embedkit.can-schedule-analysis';
  version: 2;
  bitRate: number;
  windowMs: number;
  messageCount: number;
  averageLoadPercent: number;
  synchronizedWindowLoadPercent: number;
  synchronizedBurstDurationUs: number;
  schedulableCount: number;
  missedDeadlineCount: number;
  risk: 'low' | 'moderate' | 'high' | 'critical' | 'overload';
  messages: CanScheduleMessageAnalysis[];
  notes: string[];
}

const headerAliases = {
  name: ['name', 'message', '名称', '报文', '报文名称'],
  id: ['id', 'can_id', 'canid', 'can id', '标识符'],
  format: ['format', 'frame_format', 'type', '格式', '帧格式'],
  dlc: ['dlc', 'length', 'bytes', '长度', '字节数'],
  period: ['period_ms', 'period', 'cycle_ms', '周期', '周期ms', '周期_ms'],
  deadline: ['deadline_ms', 'deadline', '截止期', '截止期ms', '截止期_ms'],
  jitter: ['jitter_ms', 'jitter', 'release_jitter_ms', '抖动', '释放抖动ms'],
} as const;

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
function headerIndex(headers: string[], aliases: readonly string[]) {
  return headers.findIndex((header) => aliases.includes(header.trim().toLowerCase()));
}
function frameFormat(value: string) {
  const normalized = value.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (['standard', 'std', '11', '11bit', '标准', '标准帧'].includes(normalized)) return false;
  if (['extended', 'ext', '29', '29bit', '扩展', '扩展帧'].includes(normalized)) return true;
  throw new Error('帧格式必须是 standard/std/11 或 extended/ext/29');
}
function numeric(value: string | undefined, label: string, minimum: number, maximum: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < minimum || parsed > maximum) throw new Error(`${label}必须在 ${minimum} 到 ${maximum} 之间`);
  return parsed;
}

export function parseCanScheduleCsv(source: string): CanScheduleParseResult {
  if (new Blob([source]).size > CAN_SCHEDULE_MAX_BYTES) throw new Error('报文清单超过 1 MiB 上限');
  const lines = source.replace(/^\uFEFF/, '').split(/\r?\n/);
  const diagnostics: CanScheduleDiagnostic[] = [], messages: CanScheduleMessage[] = [];
  const headerLine = lines.findIndex((line) => line.trim() && !line.trim().startsWith('#'));
  if (headerLine < 0) throw new Error('报文清单为空');
  const headers = splitCsvLine(lines[headerLine]);
  const indexes = {
    name: headerIndex(headers, headerAliases.name), id: headerIndex(headers, headerAliases.id),
    format: headerIndex(headers, headerAliases.format), dlc: headerIndex(headers, headerAliases.dlc),
    period: headerIndex(headers, headerAliases.period), deadline: headerIndex(headers, headerAliases.deadline),
    jitter: headerIndex(headers, headerAliases.jitter),
  };
  if ([indexes.name, indexes.id, indexes.format, indexes.dlc, indexes.period].some((index) => index < 0)) throw new Error('CSV 表头必须包含 name、id、format、dlc、period_ms');
  let ignoredLines = headerLine + 1;
  for (let index = headerLine + 1; index < lines.length; index += 1) {
    const sourceLine = index + 1, line = lines[index];
    if (!line.trim() || line.trim().startsWith('#')) { ignoredLines += 1; continue; }
    if (messages.length >= CAN_SCHEDULE_MAX_MESSAGES) { diagnostics.push({ sourceLine, message: `超过 ${CAN_SCHEDULE_MAX_MESSAGES} 条上限，后续记录未处理` }); break; }
    try {
      const columns = splitCsvLine(line), name = columns[indexes.name]?.trim(), id = columns[indexes.id]?.trim();
      const extended = frameFormat(columns[indexes.format] ?? ''), dlc = Number(columns[indexes.dlc]);
      const periodMs = numeric(columns[indexes.period], '周期', Number.MIN_VALUE, 3_600_000);
      const deadlineExplicit = indexes.deadline >= 0 && Boolean(columns[indexes.deadline]?.trim());
      const deadlineMs = deadlineExplicit ? numeric(columns[indexes.deadline], '截止期', Number.MIN_VALUE, 3_600_000) : periodMs;
      const jitterMs = indexes.jitter >= 0 && columns[indexes.jitter]?.trim() ? numeric(columns[indexes.jitter], '释放抖动', 0, 3_600_000) : 0;
      if (!name) throw new Error('报文名称为空');
      if (!Number.isInteger(dlc) || dlc < 0 || dlc > 8) throw new Error('经典 CAN DLC 必须是 0～8 的整数');
      analyzeClassicCanFrame(id, extended, '', 500_000);
      messages.push({ sourceLine, name: name.slice(0, 200), id, extended, dlc, periodMs, deadlineMs, jitterMs, deadlineExplicit });
    } catch (reason) { diagnostics.push({ sourceLine, message: reason instanceof Error ? reason.message : String(reason) }); }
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
function comparePriority(left: { idValue: number; extended: boolean }, right: { idValue: number; extended: boolean }) {
  const leftBase = left.extended ? Math.floor(left.idValue / 2 ** 18) : left.idValue;
  const rightBase = right.extended ? Math.floor(right.idValue / 2 ** 18) : right.idValue;
  if (leftBase !== rightBase) return leftBase - rightBase;
  if (left.extended !== right.extended) return left.extended ? 1 : -1;
  return left.extended ? (left.idValue & 0x3ffff) - (right.idValue & 0x3ffff) : 0;
}

export function analyzeCanSchedule(messages: CanScheduleMessage[], bitRate: number, windowMs = 10): CanScheduleAnalysis {
  if (!messages.length) throw new Error('没有可分析的有效报文');
  if (messages.length > CAN_SCHEDULE_MAX_MESSAGES) throw new Error(`报文数量不能超过 ${CAN_SCHEDULE_MAX_MESSAGES} 条`);
  if (!Number.isFinite(bitRate) || bitRate < 1_000 || bitRate > 1_000_000) throw new Error('经典 CAN 波特率必须在 1,000～1,000,000 bit/s 之间');
  if (!Number.isFinite(windowMs) || windowMs <= 0 || windowMs > 60_000) throw new Error('突发分析窗口必须大于 0 且不超过 60,000 ms');
  const base = messages.map((message) => {
    const frame = analyzeClassicCanFrame(message.id, message.extended, Array(message.dlc).fill('00').join(' '), bitRate);
    return { ...message, idValue: frame.id, idHex: frame.idHex, baseBits: frame.baseBits, worstCaseBits: frame.worstCaseBits, transmissionTimeUs: frame.worstCaseBits / bitRate * 1e6 };
  }).sort(comparePriority);
  for (let index = 1; index < base.length; index += 1) if (comparePriority(base[index - 1], base[index]) === 0) throw new Error(`报文 ${base[index - 1].name} 与 ${base[index].name} 使用相同仲裁 ID，无法建立唯一固定优先级`);
  const analyzed: CanScheduleMessageAnalysis[] = base.map((message, index) => {
    const higher = base.slice(0, index), lower = base.slice(index + 1);
    const blockingTimeUs = lower.reduce((maximum, item) => Math.max(maximum, item.transmissionTimeUs), 0);
    let responseTimeUs = message.transmissionTimeUs + blockingTimeUs, interferenceTimeUs = 0, iterations = 0, converged = false;
    const deadlineUs = message.deadlineMs * 1000;
    for (; iterations < MAX_RTA_ITERATIONS; iterations += 1) {
      interferenceTimeUs = higher.reduce((sum, item) => sum + Math.ceil((responseTimeUs + item.jitterMs * 1000) / (item.periodMs * 1000)) * item.transmissionTimeUs, 0);
      const next = message.transmissionTimeUs + blockingTimeUs + interferenceTimeUs;
      if (Math.abs(next - responseTimeUs) < 1e-9) { responseTimeUs = next; converged = true; iterations += 1; break; }
      responseTimeUs = next;
      if (responseTimeUs + message.jitterMs * 1000 > Math.max(deadlineUs * 10, 60_000_000)) break;
    }
    const worstLatencyUs = converged ? responseTimeUs + message.jitterMs * 1000 : null;
    const averageLoadPercent = message.worstCaseBits / bitRate / (message.periodMs / 1000) * 100;
    const windowReleases = Math.ceil(windowMs / message.periodMs);
    return {
      ...message, priority: index + 1, blockingTimeUs, interferenceTimeUs,
      responseTimeUs: converged ? responseTimeUs : null, worstLatencyUs, deadlineUs,
      schedulable: worstLatencyUs !== null && worstLatencyUs <= deadlineUs, iterations,
      averageLoadPercent, windowReleases,
      windowLoadPercent: message.worstCaseBits * windowReleases / bitRate / (windowMs / 1000) * 100,
    };
  });
  const averageLoadPercent = analyzed.reduce((sum, item) => sum + item.averageLoadPercent, 0);
  const synchronizedWindowLoadPercent = analyzed.reduce((sum, item) => sum + item.windowLoadPercent, 0);
  const schedulableCount = analyzed.filter((item) => item.schedulable).length;
  return {
    schema: 'embedkit.can-schedule-analysis', version: 2, bitRate, windowMs, messageCount: analyzed.length,
    averageLoadPercent, synchronizedWindowLoadPercent,
    synchronizedBurstDurationUs: analyzed.reduce((sum, item) => sum + item.transmissionTimeUs, 0),
    schedulableCount, missedDeadlineCount: analyzed.length - schedulableCount, risk: riskFor(averageLoadPercent), messages: analyzed,
    notes: [
      '响应时间使用经典 CAN、固定优先级、非抢占帧发送和理论最坏位填充长度；数值是调度模型上界，不是实测波形。',
      '数字更小的仲裁字段优先；标准帧与扩展帧共享 11 位前缀时，标准数据帧优先。阻塞项取所有低优先级帧的最长发送时间。',
      '截止期缺失时明确使用周期作为默认值；最坏延迟包含本报文释放抖动。未建模错误帧、重发、时钟误差、网关和 CAN FD 双速率段。',
    ],
  };
}

const csvCell = (value: string | number | boolean | null) => `"${String(value ?? '').replaceAll('"', '""')}"`;
export function canScheduleAnalysisCsv(analysis: CanScheduleAnalysis) {
  const rows = ['source_line,name,id,format,priority,dlc,period_ms,deadline_ms,deadline_source,jitter_ms,worst_bits,tx_us,blocking_us,interference_us,response_us,worst_latency_us,schedulable,average_load_percent'];
  for (const item of analysis.messages) rows.push([
    item.sourceLine, item.name, item.idHex, item.extended ? 'extended' : 'standard', item.priority, item.dlc,
    item.periodMs, item.deadlineMs, item.deadlineExplicit ? 'explicit' : 'period-default', item.jitterMs,
    item.worstCaseBits, item.transmissionTimeUs.toFixed(6), item.blockingTimeUs.toFixed(6), item.interferenceTimeUs.toFixed(6),
    item.responseTimeUs?.toFixed(6) ?? '', item.worstLatencyUs?.toFixed(6) ?? '', item.schedulable, item.averageLoadPercent.toFixed(6),
  ].map(csvCell).join(','));
  return rows.join('\n');
}

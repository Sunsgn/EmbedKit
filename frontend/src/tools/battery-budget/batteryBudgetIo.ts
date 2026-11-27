import { BATTERY_MAX_LOADS, type BatteryBudgetInput, type BatteryLoadInput, type BatterySchedule, analyzeBatteryBudget } from './batteryBudget';

export const BATTERY_CSV_MAX_BYTES = 256 * 1024, BATTERY_CSV_MAX_LINE_CHARS = 4096, BATTERY_EXPORT_MAX_BYTES = 2 * 1024 * 1024;
export interface BatteryCsvDiagnostic { line: number; code: string; message: string; raw: string }

const requiredHeaders = ['id', 'name', 'input_mode', 'rail_id', 'contribution_mode', 'exclusive_group_id', 'schedule_kind', 'duty_fraction', 'duration_seconds', 'events_per_day', 'current_typical_a', 'current_maximum_a'] as const;
function bytes(value: string) { return new TextEncoder().encode(value).length; }
function csvCells(line: string) { const cells: string[] = []; let value = '', quoted = false; for (let index = 0; index < line.length; index += 1) { const character = line[index]; if (character === '"') { if (quoted && line[index + 1] === '"') { value += '"'; index += 1; } else quoted = !quoted; } else if (character === ',' && !quoted) { cells.push(value); value = ''; } else value += character; } if (quoted) return null; cells.push(value); return cells; }
function numberValue(value: string, label: string) { const parsed = Number(value); if (!value.trim() || !Number.isFinite(parsed)) throw new Error(`${label}不是有限数`); return parsed; }
function schedule(kind: string, duty: string, duration: string, events: string): BatterySchedule { if (kind === 'continuous') return { kind }; if (kind === 'duty') return { kind, fraction: numberValue(duty, 'duty_fraction') }; if (kind === 'event') return { kind, durationSeconds: numberValue(duration, 'duration_seconds'), eventsPerDay: numberValue(events, 'events_per_day') }; throw new Error('schedule_kind 必须是 continuous、duty 或 event'); }

export function parseBatteryLoadsCsv(source: string) {
  if (bytes(source) > BATTERY_CSV_MAX_BYTES) throw new Error(`负载 CSV 超过 ${BATTERY_CSV_MAX_BYTES / 1024} KiB 上限`);
  const lines = source.replace(/^\uFEFF/, '').split(/\r?\n/), headerLine = lines.findIndex(line => line.trim());
  if (headerLine < 0) throw new Error('负载 CSV 为空');
  const headers = csvCells(lines[headerLine]); if (!headers) throw new Error('CSV 表头引号未闭合');
  const indexes = Object.fromEntries(headers.map((header, index) => [header.trim().toLowerCase(), index])) as Record<string, number>;
  const missing = requiredHeaders.filter(header => indexes[header] === undefined); if (missing.length) throw new Error(`CSV 缺少必需列：${missing.join('、')}`);
  const loads: BatteryLoadInput[] = [], diagnostics: BatteryCsvDiagnostic[] = [], ids = new Set<string>(); let truncated = false;
  for (let index = headerLine + 1; index < lines.length; index += 1) {
    const raw = lines[index]; if (!raw.trim()) continue;
    if (loads.length >= BATTERY_MAX_LOADS) { diagnostics.push({ line: index + 1, code: 'battery.csv.row_limit', message: `有效负载超过 ${BATTERY_MAX_LOADS} 项，后续行未处理`, raw: raw.slice(0, 300) }); truncated = true; break; }
    if (raw.length > BATTERY_CSV_MAX_LINE_CHARS) { diagnostics.push({ line: index + 1, code: 'battery.csv.line_too_long', message: `单行超过 ${BATTERY_CSV_MAX_LINE_CHARS} 字符`, raw: raw.slice(0, 300) }); continue; }
    const cells = csvCells(raw); if (!cells) { diagnostics.push({ line: index + 1, code: 'battery.csv.invalid_quotes', message: 'CSV 引号未闭合', raw: raw.slice(0, 300) }); continue; }
    const cell = (name: typeof requiredHeaders[number]) => cells[indexes[name]]?.trim() ?? '';
    try {
      const id = cell('id'), name = cell('name'), inputMode = cell('input_mode'), contributionMode = cell('contribution_mode');
      if (!id || id.length > 80) throw new Error('id 必须是 1 到 80 个字符'); if (ids.has(id)) throw new Error(`id ${id} 重复`); if (!name || name.length > 120) throw new Error('name 必须是 1 到 120 个字符');
      if (inputMode !== 'battery-current' && inputMode !== 'rail-current') throw new Error('input_mode 无效'); if (contributionMode !== 'total-state' && contributionMode !== 'incremental-load') throw new Error('contribution_mode 无效');
      const railId = cell('rail_id') || undefined, exclusiveGroupId = cell('exclusive_group_id') || undefined;
      if (inputMode === 'rail-current' && !railId) throw new Error('rail-current 负载必须填写 rail_id'); if (contributionMode === 'total-state' && !exclusiveGroupId) throw new Error('total-state 负载必须填写 exclusive_group_id');
      const load: BatteryLoadInput = { id, name, inputMode, railId, contributionMode, exclusiveGroupId, schedule: schedule(cell('schedule_kind'), cell('duty_fraction'), cell('duration_seconds'), cell('events_per_day')), currentTypicalA: numberValue(cell('current_typical_a'), 'current_typical_a'), currentMaximumA: numberValue(cell('current_maximum_a'), 'current_maximum_a') };
      ids.add(id); loads.push(load);
    } catch (reason) { diagnostics.push({ line: index + 1, code: 'battery.csv.invalid_row', message: reason instanceof Error ? reason.message : String(reason), raw: raw.slice(0, 300) }); }
  }
  return { loads, diagnostics, truncated, totalLines: lines.length };
}

const spreadsheetSafe = (value: string) => /^[=+\-@]/.test(value) ? `'${value}` : value;
const csvCell = (value: unknown) => `"${spreadsheetSafe(String(value ?? '')).replaceAll('"', '""')}"`;
function bounded(value: string) { if (bytes(value) > BATTERY_EXPORT_MAX_BYTES) throw new Error('电池预算导出超过 2 MiB 上限'); return value; }
type BatteryAnalysis = Awaited<ReturnType<typeof analyzeBatteryBudget>>;

export function batteryBudgetLoadsCsv(analysis: BatteryAnalysis) {
  return bounded(`\uFEFF${[['id', 'name', 'active_fraction', 'typical_wh_per_day', 'worst_wh_per_day', 'typical_share', 'worst_share'], ...analysis.result.loads.map(item => [item.id, item.name, item.activeFraction, item.typicalEnergyWhPerDay, item.worstEnergyWhPerDay, item.typicalShare, item.worstShare])].map(row => row.map(csvCell).join(',')).join('\r\n')}`);
}
export function batteryBudgetJson(analysis: BatteryAnalysis) { return bounded(JSON.stringify(analysis, null, 2)); }
function markdown(value: unknown) { return String(value ?? '').replaceAll('|', '\\|').replaceAll('\r', ' ').replaceAll('\n', ' '); }
export function batteryBudgetMarkdown(analysis: BatteryAnalysis) {
  const loads = analysis.result.loads.map(item => `| ${markdown(item.name)} | ${(item.activeFraction * 100).toFixed(4)}% | ${item.typicalEnergyWhPerDay.toFixed(8)} | ${item.worstEnergyWhPerDay.toFixed(8)} | ${(item.worstShare * 100).toFixed(2)}% |`).join('\n');
  const findings = analysis.findings.map(item => `- **${item.status} · ${markdown(item.code)}**：${markdown(item.title)}；${markdown(item.basis)}`).join('\n');
  return bounded(`# 电池续航与功耗预算\n\n- 方案：${markdown(analysis.input.name)}\n- 算法：${analysis.algorithmId} v${analysis.algorithmVersion}\n- 输入摘要：\`${analysis.inputDigest}\`\n- 计算时间：${analysis.calculatedAt}\n- 总体状态：${analysis.overallStatus}\n- 典型/最坏续航：${analysis.result.typicalRuntime.days.toFixed(4)} / ${analysis.result.worstRuntime.days.toFixed(4)} 天\n\n## 结论\n\n${findings || '- 无'}\n\n## 负载证据\n\n| 负载 | 活跃占比 | 典型 Wh/天 | 最坏 Wh/天 | 最坏占比 |\n|---|---:|---:|---:|---:|\n${loads}\n\n## 假设\n\n${analysis.assumptions.map(item => `- ${markdown(item)}`).join('\n')}\n\n## 能力边界\n\n${analysis.boundaries.map(item => `- ${markdown(item)}`).join('\n')}\n`);
}

export const BATTERY_LOAD_CSV_TEMPLATE = requiredHeaders.join(',');
export function mergeImportedBatteryLoads(input: BatteryBudgetInput, imported: BatteryLoadInput[]) { return { ...input, loads: imported.slice(0, BATTERY_MAX_LOADS) }; }

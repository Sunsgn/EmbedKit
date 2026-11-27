import {
  INTERRUPT_MAX_SOURCES,
  type InterruptBudgetInput,
  type InterruptSourceInput,
  analyzeInterruptBudget,
} from "./interruptBudget";
export const INTERRUPT_CSV_MAX_BYTES = 256 * 1024,
  INTERRUPT_EXPORT_MAX_BYTES = 2 * 1024 * 1024;
export const INTERRUPT_CSV_TEMPLATE =
  "id,name,priority,typical_rate_hz,maximum_rate_hz,typical_execution_us,maximum_execution_us,maximum_critical_us,stack_frame_bytes,deadline_us";
export interface InterruptCsvDiagnostic {
  line: number;
  code: string;
  message: string;
  raw: string;
}
const bytes = (value: string) => new TextEncoder().encode(value).length;
const record = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
function cells(line: string) {
  const output: string[] = [];
  let value = "",
    quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        value += '"';
        index += 1;
      } else quoted = !quoted;
    } else if (character === "," && !quoted) {
      output.push(value);
      value = "";
    } else value += character;
  }
  if (quoted) return null;
  output.push(value);
  return output;
}
function numeric(value: string, label: string, optional = false) {
  if (!value.trim() && optional) return undefined;
  const parsed = Number(value);
  if (!value.trim() || !Number.isFinite(parsed))
    throw new Error(`${label}不是有限数`);
  return parsed;
}
export function parseInterruptSourcesCsv(source: string) {
  if (bytes(source) > INTERRUPT_CSV_MAX_BYTES)
    throw new Error("中断源 CSV 超过 256 KiB 上限");
  const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/),
    headerIndex = lines.findIndex((line) => line.trim());
  if (headerIndex < 0) throw new Error("中断源 CSV 为空");
  const header = cells(lines[headerIndex]);
  if (!header) throw new Error("CSV 表头引号未闭合");
  const indexes = Object.fromEntries(
    header.map((item, index) => [item.trim().toLowerCase(), index]),
  ) as Record<string, number>;
  const required = [
      "id",
      "name",
      "priority",
      "typical_rate_hz",
      "maximum_rate_hz",
      "typical_execution_us",
      "maximum_execution_us",
      "maximum_critical_us",
      "stack_frame_bytes",
      "deadline_us",
    ] as const,
    missing = required.filter((item) => indexes[item] === undefined);
  if (missing.length) throw new Error(`CSV 缺少必需列：${missing.join("、")}`);
  const sources: InterruptSourceInput[] = [],
    diagnostics: InterruptCsvDiagnostic[] = [],
    ids = new Set<string>();
  let truncated = false;
  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    const raw = lines[index];
    if (!raw.trim()) continue;
    if (sources.length >= INTERRUPT_MAX_SOURCES) {
      diagnostics.push({
        line: index + 1,
        code: "interrupt.csv.row_limit",
        message: "有效中断源超过 128 个，后续行未处理",
        raw: raw.slice(0, 300),
      });
      truncated = true;
      break;
    }
    const row = cells(raw);
    if (!row) {
      diagnostics.push({
        line: index + 1,
        code: "interrupt.csv.invalid_quotes",
        message: "CSV 引号未闭合",
        raw: raw.slice(0, 300),
      });
      continue;
    }
    const cell = (name: (typeof required)[number]) =>
      row[indexes[name]]?.trim() ?? "";
    try {
      const id = cell("id"),
        name = cell("name");
      if (!id || ids.has(id))
        throw new Error(!id ? "id 不能为空" : `id ${id} 重复`);
      if (!name) throw new Error("name 不能为空");
      const item: InterruptSourceInput = {
        id,
        name,
        priority: numeric(cell("priority"), "priority")!,
        typicalRateHz: numeric(cell("typical_rate_hz"), "typical_rate_hz")!,
        maximumRateHz: numeric(cell("maximum_rate_hz"), "maximum_rate_hz")!,
        typicalExecutionUs: numeric(
          cell("typical_execution_us"),
          "typical_execution_us",
        )!,
        maximumExecutionUs: numeric(
          cell("maximum_execution_us"),
          "maximum_execution_us",
        )!,
        maximumCriticalSectionUs: numeric(
          cell("maximum_critical_us"),
          "maximum_critical_us",
        )!,
        stackFrameBytes: numeric(
          cell("stack_frame_bytes"),
          "stack_frame_bytes",
        )!,
        deadlineUs: numeric(cell("deadline_us"), "deadline_us", true),
      };
      ids.add(id);
      sources.push(item);
    } catch (reason) {
      diagnostics.push({
        line: index + 1,
        code: "interrupt.csv.invalid_row",
        message: reason instanceof Error ? reason.message : String(reason),
        raw: raw.slice(0, 300),
      });
    }
  }
  return { sources, diagnostics, truncated, totalLines: lines.length };
}
export const mergeInterruptSources = (
  input: InterruptBudgetInput,
  sources: InterruptSourceInput[],
): InterruptBudgetInput => ({
  ...input,
  sources: sources.slice(0, INTERRUPT_MAX_SOURCES),
});
export function normalizeInterruptBudgetInput(
  value: unknown,
): InterruptBudgetInput | null {
  if (
    !record(value) ||
    typeof value.name !== "string" ||
    typeof value.stackBudgetBytes !== "number" ||
    !Array.isArray(value.sources)
  )
    return null;
  return structuredClone(value) as unknown as InterruptBudgetInput;
}
export function importInterruptBudgetInput(value: unknown) {
  if (!record(value)) throw new Error("导入内容必须是 JSON 对象");
  const candidate =
    value.toolId === "interrupt-budget"
      ? normalizeInterruptBudgetInput(value.input)
      : normalizeInterruptBudgetInput(value);
  if (!candidate) throw new Error("JSON 不包含兼容的中断预算输入");
  return candidate;
}
const bounded = (value: string) => {
    if (bytes(value) > INTERRUPT_EXPORT_MAX_BYTES)
      throw new Error("中断预算导出超过 2 MiB 上限");
    return value;
  },
  safe = (value: string) => (/^[=+\-@]/.test(value) ? `'${value}` : value),
  csv = (value: unknown) =>
    `"${safe(String(value ?? "")).replaceAll('"', '""')}"`;
type Analysis = Awaited<ReturnType<typeof analyzeInterruptBudget>>;
export const interruptBudgetJson = (analysis: Analysis) =>
  bounded(JSON.stringify(analysis, null, 2));
export const interruptBudgetCsv = (analysis: Analysis) =>
  bounded(
    `\uFEFF${[["id", "name", "priority", "response_us", "deadline_us", "margin_percent", "status"], ...analysis.result.response.map((item) => [item.id, item.name, item.priority, item.responseTimeUs, item.deadlineUs, item.marginPercent, item.status])].map((row) => row.map(csv).join(",")).join("\r\n")}`,
  );
const md = (value: unknown) =>
  String(value ?? "")
    .replaceAll("|", "\\|")
    .replaceAll("\r", " ")
    .replaceAll("\n", " ");
export const interruptBudgetMarkdown = (analysis: Analysis) =>
  bounded(
    `# 中断负载与响应时间\n\n- 方案：${md(analysis.input.name)}\n- 算法：${analysis.algorithmId} v${analysis.algorithmVersion}\n- 输入摘要：\`${analysis.inputDigest}\`\n- 状态：${analysis.overallStatus}\n- 最坏 CPU 占用：${(analysis.result.maximumCpuUtilization * 100).toFixed(3)}%\n- 保守嵌套栈：${analysis.result.maximumNestedStackBytes} B\n\n## 结论\n\n${analysis.findings.map((item) => `- **${item.status} · ${md(item.code)}**：${md(item.title)}；${md(item.basis)}`).join("\n")}\n\n## 能力边界\n\n${analysis.boundaries.map((item) => `- ${md(item)}`).join("\n")}\n`,
  );

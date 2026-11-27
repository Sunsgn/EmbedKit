import {
  DMA_MAX_SOURCES,
  type DmaBudgetInput,
  type DmaSourceInput,
  analyzeDmaBudget,
} from "./dmaBudget";

export const DMA_SOURCE_CSV_MAX_BYTES = 256 * 1024;
export const DMA_EXPORT_MAX_BYTES = 2 * 1024 * 1024;
export const DMA_SOURCE_CSV_TEMPLATE =
  "id,name,payload_bytes,framing_bytes,samples_per_second,additional_burst_samples,dma_block_bytes";
export interface DmaCsvDiagnostic {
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
function numberValue(value: string, label: string) {
  const parsed = Number(value);
  if (!value.trim() || !Number.isFinite(parsed))
    throw new Error(`${label}不是有限数`);
  return parsed;
}
export function parseDmaSourcesCsv(source: string) {
  if (bytes(source) > DMA_SOURCE_CSV_MAX_BYTES)
    throw new Error(
      `数据源 CSV 超过 ${DMA_SOURCE_CSV_MAX_BYTES / 1024} KiB 上限`,
    );
  const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/),
    headerIndex = lines.findIndex((line) => line.trim());
  if (headerIndex < 0) throw new Error("数据源 CSV 为空");
  const header = cells(lines[headerIndex]);
  if (!header) throw new Error("CSV 表头引号未闭合");
  const indexes = Object.fromEntries(
    header.map((item, index) => [item.trim().toLowerCase(), index]),
  ) as Record<string, number>;
  const required = [
      "id",
      "name",
      "payload_bytes",
      "framing_bytes",
      "samples_per_second",
      "additional_burst_samples",
      "dma_block_bytes",
    ] as const,
    missing = required.filter((item) => indexes[item] === undefined);
  if (missing.length) throw new Error(`CSV 缺少必需列：${missing.join("、")}`);
  const sources: DmaSourceInput[] = [],
    diagnostics: DmaCsvDiagnostic[] = [],
    ids = new Set<string>();
  let truncated = false;
  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    const raw = lines[index];
    if (!raw.trim()) continue;
    if (sources.length >= DMA_MAX_SOURCES) {
      diagnostics.push({
        line: index + 1,
        code: "dma.csv.row_limit",
        message: `有效数据源超过 ${DMA_MAX_SOURCES} 个，后续行未处理`,
        raw: raw.slice(0, 300),
      });
      truncated = true;
      break;
    }
    if (raw.length > 4096) {
      diagnostics.push({
        line: index + 1,
        code: "dma.csv.line_too_long",
        message: "单行超过 4096 字符",
        raw: raw.slice(0, 300),
      });
      continue;
    }
    const row = cells(raw);
    if (!row) {
      diagnostics.push({
        line: index + 1,
        code: "dma.csv.invalid_quotes",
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
      if (!id || id.length > 80) throw new Error("id 必须是 1 到 80 个字符");
      if (ids.has(id)) throw new Error(`id ${id} 重复`);
      if (!name || name.length > 120)
        throw new Error("name 必须是 1 到 120 个字符");
      const item = {
        id,
        name,
        payloadBytesPerSample: numberValue(
          cell("payload_bytes"),
          "payload_bytes",
        ),
        framingBytesPerSample: numberValue(
          cell("framing_bytes"),
          "framing_bytes",
        ),
        samplesPerSecond: numberValue(
          cell("samples_per_second"),
          "samples_per_second",
        ),
        maximumAdditionalBurstSamples: numberValue(
          cell("additional_burst_samples"),
          "additional_burst_samples",
        ),
        dmaBlockBytes: numberValue(cell("dma_block_bytes"), "dma_block_bytes"),
      };
      ids.add(id);
      sources.push(item);
    } catch (reason) {
      diagnostics.push({
        line: index + 1,
        code: "dma.csv.invalid_row",
        message: reason instanceof Error ? reason.message : String(reason),
        raw: raw.slice(0, 300),
      });
    }
  }
  return { sources, diagnostics, truncated, totalLines: lines.length };
}
export function mergeDmaSources(
  input: DmaBudgetInput,
  sources: DmaSourceInput[],
): DmaBudgetInput {
  return { ...input, sources: sources.slice(0, DMA_MAX_SOURCES) };
}
export function normalizeDmaBudgetInput(value: unknown): DmaBudgetInput | null {
  if (
    !record(value) ||
    typeof value.name !== "string" ||
    typeof value.ringCapacityBytes !== "number" ||
    !Array.isArray(value.sources) ||
    !Array.isArray(value.peakScenarios)
  )
    return null;
  return structuredClone(value) as unknown as DmaBudgetInput;
}
export function importDmaBudgetInput(value: unknown) {
  if (!record(value)) throw new Error("导入内容必须是 JSON 对象");
  const candidate =
    value.toolId === "dma-budget"
      ? normalizeDmaBudgetInput(value.input)
      : normalizeDmaBudgetInput(value);
  if (!candidate) throw new Error("JSON 不包含兼容的 DMA 预算输入");
  return candidate;
}
const bounded = (value: string) => {
  if (bytes(value) > DMA_EXPORT_MAX_BYTES)
    throw new Error("DMA 预算导出超过 2 MiB 上限");
  return value;
};
const safe = (value: string) => (/^[=+\-@]/.test(value) ? `'${value}` : value);
const csv = (value: unknown) =>
  `"${safe(String(value ?? "")).replaceAll('"', '""')}"`;
type Analysis = Awaited<ReturnType<typeof analyzeDmaBudget>>;
export const dmaBudgetJson = (analysis: Analysis) =>
  bounded(JSON.stringify(analysis, null, 2));
export const dmaBudgetCsv = (analysis: Analysis) =>
  bounded(
    `\uFEFF${[["id", "name", "bytes_per_sample", "average_bytes_per_second", "additional_burst_bytes", "descriptors_per_second"], ...analysis.result.sources.map((item) => [item.id, item.name, item.bytesPerSample, item.averageBytesPerSecond, item.additionalBurstBytes, item.descriptorsPerSecond])].map((row) => row.map(csv).join(",")).join("\r\n")}`,
  );
const markdown = (value: unknown) =>
  String(value ?? "")
    .replaceAll("|", "\\|")
    .replaceAll("\r", " ")
    .replaceAll("\n", " ");
export function dmaBudgetMarkdown(analysis: Analysis) {
  return bounded(
    `# DMA / 环形缓冲区与数据带宽\n\n- 方案：${markdown(analysis.input.name)}\n- 算法：${analysis.algorithmId} v${analysis.algorithmVersion}\n- 输入摘要：\`${analysis.inputDigest}\`\n- 状态：${analysis.overallStatus}\n- 平均输入：${analysis.result.averageIngressBytesPerSecond.toFixed(3)} B/s\n- DMA 总利用率：${(analysis.result.dmaTotalUtilization * 100).toFixed(3)}%\n\n## 结论\n\n${analysis.findings.map((item) => `- **${item.status} · ${markdown(item.code)}**：${markdown(item.title)}；${markdown(item.basis)}`).join("\n")}\n\n## 场景\n\n${analysis.result.scenarios.map((item) => `- ${markdown(item.name)}：需要 ${item.requiredBytes} B，差额 ${item.marginBytes} B。`).join("\n") || "- 未配置"}\n\n## 假设\n\n${analysis.assumptions.map((item) => `- ${markdown(item)}`).join("\n")}\n\n## 能力边界\n\n${analysis.boundaries.map((item) => `- ${markdown(item)}`).join("\n")}\n`,
  );
}

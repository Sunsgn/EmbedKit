import {
  I2C_MAX_DEVICES,
  type I2cBudgetInput,
  type I2cSinkDevice,
  analyzeI2cBudget,
} from "./i2cBudget";

export const I2C_DEVICE_CSV_MAX_BYTES = 128 * 1024;
export const I2C_DEVICE_CSV_MAX_LINE_CHARS = 2048;
export const I2C_EXPORT_MAX_BYTES = 2 * 1024 * 1024;
export const I2C_DEVICE_CSV_TEMPLATE = "id,name,vol_max_v,sink_current_a";
export interface I2cCsvDiagnostic {
  line: number;
  code: string;
  message: string;
  raw: string;
}

const bytes = (value: string) => new TextEncoder().encode(value).length;
const record = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const bounded = (value: string) => {
  if (bytes(value) > I2C_EXPORT_MAX_BYTES)
    throw new Error("I²C 分析导出超过 2 MiB 上限");
  return value;
};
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

export function parseI2cDevicesCsv(source: string) {
  if (bytes(source) > I2C_DEVICE_CSV_MAX_BYTES)
    throw new Error(
      `器件 CSV 超过 ${I2C_DEVICE_CSV_MAX_BYTES / 1024} KiB 上限`,
    );
  const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/),
    headerIndex = lines.findIndex((line) => line.trim());
  if (headerIndex < 0) throw new Error("器件 CSV 为空");
  const header = cells(lines[headerIndex]);
  if (!header) throw new Error("CSV 表头引号未闭合");
  const indexes = Object.fromEntries(
    header.map((item, index) => [item.trim().toLowerCase(), index]),
  ) as Record<string, number>;
  const required = ["id", "name", "vol_max_v", "sink_current_a"] as const,
    missing = required.filter((item) => indexes[item] === undefined);
  if (missing.length) throw new Error(`CSV 缺少必需列：${missing.join("、")}`);
  const devices: I2cSinkDevice[] = [],
    diagnostics: I2cCsvDiagnostic[] = [],
    ids = new Set<string>();
  let truncated = false;
  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    const raw = lines[index];
    if (!raw.trim()) continue;
    if (devices.length >= I2C_MAX_DEVICES) {
      diagnostics.push({
        line: index + 1,
        code: "i2c.csv.row_limit",
        message: `有效器件超过 ${I2C_MAX_DEVICES} 个，后续行未处理`,
        raw: raw.slice(0, 300),
      });
      truncated = true;
      break;
    }
    if (raw.length > I2C_DEVICE_CSV_MAX_LINE_CHARS) {
      diagnostics.push({
        line: index + 1,
        code: "i2c.csv.line_too_long",
        message: `单行超过 ${I2C_DEVICE_CSV_MAX_LINE_CHARS} 字符`,
        raw: raw.slice(0, 300),
      });
      continue;
    }
    const row = cells(raw);
    if (!row) {
      diagnostics.push({
        line: index + 1,
        code: "i2c.csv.invalid_quotes",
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
      const device = {
        id,
        name,
        lowLevelMaximumV: numberValue(cell("vol_max_v"), "vol_max_v"),
        sinkCurrentA: numberValue(cell("sink_current_a"), "sink_current_a"),
      };
      ids.add(id);
      devices.push(device);
    } catch (reason) {
      diagnostics.push({
        line: index + 1,
        code: "i2c.csv.invalid_row",
        message: reason instanceof Error ? reason.message : String(reason),
        raw: raw.slice(0, 300),
      });
    }
  }
  return { devices, diagnostics, truncated, totalLines: lines.length };
}

export function mergeI2cDevices(
  input: I2cBudgetInput,
  devices: I2cSinkDevice[],
): I2cBudgetInput {
  return { ...input, devices: devices.slice(0, I2C_MAX_DEVICES) };
}
export function normalizeI2cBudgetInput(value: unknown): I2cBudgetInput | null {
  if (
    !record(value) ||
    typeof value.name !== "string" ||
    typeof value.mode !== "string" ||
    !Array.isArray(value.devices) ||
    typeof value.busVoltageV !== "number"
  )
    return null;
  return structuredClone(value) as unknown as I2cBudgetInput;
}
export function importI2cBudgetInput(value: unknown) {
  if (!record(value)) throw new Error("导入内容必须是 JSON 对象");
  const candidate =
    value.toolId === "i2c-budget"
      ? normalizeI2cBudgetInput(value.input)
      : normalizeI2cBudgetInput(value);
  if (!candidate) throw new Error("JSON 不包含兼容的 I²C 预算输入");
  return candidate;
}

const safe = (value: string) => (/^[=+\-@]/.test(value) ? `'${value}` : value);
const csv = (value: unknown) =>
  `"${safe(String(value ?? "")).replaceAll('"', '""')}"`;
type Analysis = Awaited<ReturnType<typeof analyzeI2cBudget>>;
export function i2cBudgetJson(analysis: Analysis) {
  return bounded(JSON.stringify(analysis, null, 2));
}
export function i2cBudgetCsv(analysis: Analysis) {
  return bounded(
    `\uFEFF${[["code", "status", "title", "basis", "confidence"], ...analysis.findings.map((item) => [item.code, item.status, item.title, item.basis, item.confidence])].map((row) => row.map(csv).join(",")).join("\r\n")}`,
  );
}
const markdown = (value: unknown) =>
  String(value ?? "")
    .replaceAll("|", "\\|")
    .replaceAll("\r", " ")
    .replaceAll("\n", " ");
export function i2cBudgetMarkdown(analysis: Analysis) {
  return bounded(
    `# I²C 上拉与时序裕量\n\n- 方案：${markdown(analysis.input.name)}\n- 算法：${analysis.algorithmId} v${analysis.algorithmVersion}\n- 输入摘要：\`${analysis.inputDigest}\`\n- 状态：${analysis.overallStatus}\n- 上拉允许范围：${analysis.result.resistanceMinimumOhm?.toFixed(3) ?? "未知"} ～ ${analysis.result.resistanceMaximumOhm.toFixed(3)} Ω\n- 最坏计算上升时间：${analysis.result.worstRiseTimeNs?.toFixed(3) ?? "阈值不可达"} ns\n\n## 结论\n\n${analysis.findings.map((item) => `- **${item.status} · ${markdown(item.code)}**：${markdown(item.title)}；${markdown(item.basis)}`).join("\n")}\n\n## 假设\n\n${analysis.assumptions.map((item) => `- ${markdown(item)}`).join("\n")}\n\n## 能力边界\n\n${analysis.boundaries.map((item) => `- ${markdown(item)}`).join("\n")}\n`,
  );
}

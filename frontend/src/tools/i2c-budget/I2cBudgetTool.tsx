import { useState, type ChangeEvent, type ReactNode } from "react";
import { Download, Plus, Save, Trash2, Upload } from "lucide-react";
import { downloadBrowserText } from "../../services/browserDownload";
import {
  deleteToolPreset,
  listToolPresets,
  saveToolPreset,
  type ToolPreset,
} from "../../services/toolPresetStore";
import {
  analyzeI2cBudget,
  I2C_MODE_SPECS,
  type I2cBudgetInput,
  type I2cSinkDevice,
} from "./i2cBudget";
import {
  I2C_DEVICE_CSV_MAX_BYTES,
  I2C_DEVICE_CSV_TEMPLATE,
  i2cBudgetCsv,
  i2cBudgetJson,
  i2cBudgetMarkdown,
  importI2cBudgetInput,
  mergeI2cDevices,
  normalizeI2cBudgetInput,
  parseI2cDevicesCsv,
  type I2cCsvDiagnostic,
} from "./i2cBudgetIo";

type Analysis = Awaited<ReturnType<typeof analyzeI2cBudget>>;
type Notice = { kind: "error" | "success"; message: string } | null;
const TOOL_ID = "i2c-budget";
const initialInput = (): I2cBudgetInput => ({
  name: "400 kHz 传感器总线",
  mode: "fast",
  busVoltageV: 3.3,
  configuredFrequencyHz: 400_000,
  controllerClockTolerancePercent: 1,
  busCapacitancePf: 100,
  capacitanceTolerancePercent: 10,
  pullupResistanceOhm: 2_200,
  pullupTolerancePercent: 1,
  totalLeakageMaximumA: 0.000002,
  requiredMarginPercent: 10,
  devices: [
    {
      id: "sensor",
      name: "传感器",
      lowLevelMaximumV: 0.4,
      sinkCurrentA: 0.003,
    },
  ],
  measured: {},
});
const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="text-[10px] text-gray-500">
    {label}
    {children}
  </label>
);
const NumberField = ({
  label,
  value,
  set,
  optional = false,
}: {
  label: string;
  value: number | undefined;
  set: (value: number | undefined) => void;
  optional?: boolean;
}) => (
  <Field label={label}>
    <input
      aria-label={label}
      type="number"
      step="any"
      value={value ?? ""}
      placeholder={optional ? "可选" : undefined}
      onChange={(event) =>
        set(
          event.target.value === "" && optional
            ? undefined
            : Number(event.target.value),
        )
      }
      className="field mt-1"
    />
  </Field>
);
const colors: Record<string, string> = {
  passed: "text-green-400",
  marginal: "text-yellow-400",
  failed: "text-red-400",
  unknown: "text-orange-300",
};
const id = () =>
  `device-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

export default function I2cBudgetTool() {
  const [input, setInput] = useState<I2cBudgetInput>(initialInput),
    [analysis, setAnalysis] = useState<Analysis | null>(null),
    [notice, setNotice] = useState<Notice>(null),
    [busy, setBusy] = useState(false);
  const [presetId, setPresetId] = useState(""),
    [presetName, setPresetName] = useState(""),
    [presets, setPresets] = useState<ToolPreset<I2cBudgetInput>[]>(() =>
      listToolPresets(TOOL_ID, normalizeI2cBudgetInput),
    );
  const [diagnostics, setDiagnostics] = useState<I2cCsvDiagnostic[]>([]);
  const setNumber = (key: keyof I2cBudgetInput, value: number | undefined) =>
    setInput((current) => ({ ...current, [key]: value ?? 0 }));
  const updateDevice = (index: number, patch: Partial<I2cSinkDevice>) =>
    setInput((current) => ({
      ...current,
      devices: current.devices.map((item, itemIndex) =>
        itemIndex === index ? { ...item, ...patch } : item,
      ),
    }));
  const calculate = async () => {
    setBusy(true);
    setNotice(null);
    try {
      setAnalysis(await analyzeI2cBudget(input));
      setNotice({ kind: "success", message: "已重新计算上拉窗口和时序裕量。" });
    } catch (reason) {
      setAnalysis(null);
      setNotice({
        kind: "error",
        message: reason instanceof Error ? reason.message : String(reason),
      });
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    try {
      await analyzeI2cBudget(input);
      const saved = saveToolPreset(
        TOOL_ID,
        presetName || input.name,
        input,
        normalizeI2cBudgetInput,
        localStorage,
        presetId || undefined,
      );
      setPresetId(saved.id);
      setPresetName(saved.name);
      setPresets(listToolPresets(TOOL_ID, normalizeI2cBudgetInput));
      setNotice({ kind: "success", message: `已保存方案“${saved.name}”。` });
    } catch (reason) {
      setNotice({
        kind: "error",
        message: reason instanceof Error ? reason.message : String(reason),
      });
    }
  };
  const load = (selectedId: string) => {
    setPresetId(selectedId);
    const selected = presets.find((item) => item.id === selectedId);
    if (!selected) return;
    setInput(structuredClone(selected.value));
    setPresetName(selected.name);
    setAnalysis(null);
    setNotice({
      kind: "success",
      message: `已恢复方案“${selected.name}”，请重新计算。`,
    });
  };
  const remove = () => {
    if (!presetId) return;
    deleteToolPreset(TOOL_ID, presetId);
    setPresets(listToolPresets(TOOL_ID, normalizeI2cBudgetInput));
    setPresetId("");
    setPresetName("");
    setNotice({ kind: "success", message: "已删除所选本地方案。" });
  };
  const importCsv = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      if (file.size > I2C_DEVICE_CSV_MAX_BYTES)
        throw new Error(
          `器件 CSV 超过 ${I2C_DEVICE_CSV_MAX_BYTES / 1024} KiB 上限`,
        );
      const parsed = parseI2cDevicesCsv(await file.text());
      setInput((current) => mergeI2cDevices(current, parsed.devices));
      setDiagnostics(parsed.diagnostics);
      setAnalysis(null);
      setNotice({
        kind: parsed.diagnostics.length ? "error" : "success",
        message: `已导入 ${parsed.devices.length} 个器件；隔离 ${parsed.diagnostics.length} 行。`,
      });
    } catch (reason) {
      setNotice({
        kind: "error",
        message: reason instanceof Error ? reason.message : String(reason),
      });
    }
  };
  const importJson = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      if (file.size > 2 * 1024 * 1024)
        throw new Error("JSON 文件超过 2 MiB 上限");
      const next = importI2cBudgetInput(
        JSON.parse(await file.text()) as unknown,
      );
      await analyzeI2cBudget(next);
      setInput(next);
      setAnalysis(null);
      setPresetId("");
      setPresetName("");
      setNotice({
        kind: "success",
        message: `已导入方案“${next.name}”，请重新计算。`,
      });
    } catch (reason) {
      setNotice({
        kind: "error",
        message: reason instanceof Error ? reason.message : String(reason),
      });
    }
  };
  const exportResult = (kind: "json" | "csv" | "md") => {
    if (!analysis) return;
    downloadBrowserText(
      kind === "json"
        ? i2cBudgetJson(analysis)
        : kind === "csv"
          ? i2cBudgetCsv(analysis)
          : i2cBudgetMarkdown(analysis),
      `i2c-budget-${Date.now()}.${kind}`,
      kind === "json"
        ? "application/json;charset=utf-8"
        : kind === "csv"
          ? "text/csv;charset=utf-8"
          : "text/markdown;charset=utf-8",
    );
  };
  const measured = input.measured ?? {};
  return (
    <div className="space-y-4">
      <section className="rounded border border-[#30363d] p-3">
        <div className="flex flex-wrap items-end gap-2">
          <Field label="方案名称">
            <input
              aria-label="方案名称"
              value={input.name}
              maxLength={120}
              onChange={(event) =>
                setInput((current) => ({
                  ...current,
                  name: event.target.value,
                }))
              }
              className="field mt-1 min-w-48"
            />
          </Field>
          <Field label="本地方案">
            <select
              aria-label="本地方案"
              value={presetId}
              onChange={(event) => load(event.target.value)}
              className="field mt-1 min-w-48"
            >
              <option value="">未选择</option>
              {presets.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="保存名称">
            <input
              aria-label="保存名称"
              value={presetName}
              maxLength={60}
              placeholder={input.name}
              onChange={(event) => setPresetName(event.target.value)}
              className="field mt-1 min-w-40"
            />
          </Field>
          <button
            onClick={save}
            className="flex items-center gap-1 rounded border border-[#30363d] px-3 py-2 text-xs"
          >
            <Save size={12} />
            保存
          </button>
          <button
            onClick={remove}
            disabled={!presetId}
            className="flex items-center gap-1 rounded border border-[#30363d] px-3 py-2 text-xs disabled:opacity-30"
          >
            <Trash2 size={12} />
            删除
          </button>
          <label className="flex cursor-pointer items-center gap-1 rounded border border-[#30363d] px-3 py-2 text-xs">
            <Upload size={12} />
            导入 JSON
            <input
              aria-label="导入 I2C 方案 JSON"
              type="file"
              accept=".json,application/json"
              onChange={importJson}
              className="hidden"
            />
          </label>
        </div>
      </section>
      <section className="rounded border border-[#30363d] p-3">
        <h3 className="mb-3 text-xs font-semibold text-blue-300">
          总线、电阻与裕量条件
        </h3>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4 lg:grid-cols-6">
          <Field label="I²C 模式">
            <select
              aria-label="I²C 模式"
              value={input.mode}
              onChange={(event) =>
                setInput((current) => ({
                  ...current,
                  mode: event.target.value as I2cBudgetInput["mode"],
                  customLimits:
                    event.target.value === "custom"
                      ? (current.customLimits ?? { ...I2C_MODE_SPECS.fast })
                      : current.customLimits,
                }))
              }
              className="field mt-1"
            >
              <option value="standard">Standard 100 kHz</option>
              <option value="fast">Fast 400 kHz</option>
              <option value="fast-plus">Fast-mode Plus 1 MHz</option>
              <option value="custom">自定义限制</option>
            </select>
          </Field>
          <NumberField
            label="总线电压 V"
            value={input.busVoltageV}
            set={(value) => setNumber("busVoltageV", value)}
          />
          <NumberField
            label="配置频率 Hz"
            value={input.configuredFrequencyHz}
            set={(value) => setNumber("configuredFrequencyHz", value)}
          />
          <NumberField
            label="控制器时钟容差 %"
            value={input.controllerClockTolerancePercent}
            set={(value) => setNumber("controllerClockTolerancePercent", value)}
          />
          <NumberField
            label="总线电容 pF"
            value={input.busCapacitancePf}
            set={(value) => setNumber("busCapacitancePf", value)}
          />
          <NumberField
            label="电容容差 %"
            value={input.capacitanceTolerancePercent}
            set={(value) => setNumber("capacitanceTolerancePercent", value)}
          />
          <NumberField
            label="上拉电阻 Ω"
            value={input.pullupResistanceOhm}
            set={(value) => setNumber("pullupResistanceOhm", value)}
          />
          <NumberField
            label="电阻容差 %"
            value={input.pullupTolerancePercent}
            set={(value) => setNumber("pullupTolerancePercent", value)}
          />
          <NumberField
            label="总线最大漏电流 A"
            value={input.totalLeakageMaximumA}
            set={(value) => setNumber("totalLeakageMaximumA", value)}
          />
          <NumberField
            label="要求裕量 %"
            value={input.requiredMarginPercent}
            set={(value) => setNumber("requiredMarginPercent", value)}
          />
        </div>
        {input.mode === "custom" && input.customLimits && (
          <div className="mt-3 grid grid-cols-2 gap-2 border-t border-[#30363d] pt-3 md:grid-cols-5">
            <NumberField
              label="自定义最高频率 Hz"
              value={input.customLimits.maximumFrequencyHz}
              set={(value) =>
                setInput((current) => ({
                  ...current,
                  customLimits: {
                    ...current.customLimits!,
                    maximumFrequencyHz: value ?? 0,
                  },
                }))
              }
            />
            <NumberField
              label="自定义最大上升 ns"
              value={input.customLimits.maximumRiseTimeNs}
              set={(value) =>
                setInput((current) => ({
                  ...current,
                  customLimits: {
                    ...current.customLimits!,
                    maximumRiseTimeNs: value ?? 0,
                  },
                }))
              }
            />
            <NumberField
              label="自定义最小低电平 ns"
              value={input.customLimits.minimumLowTimeNs}
              set={(value) =>
                setInput((current) => ({
                  ...current,
                  customLimits: {
                    ...current.customLimits!,
                    minimumLowTimeNs: value ?? 0,
                  },
                }))
              }
            />
            <NumberField
              label="自定义最小高电平 ns"
              value={input.customLimits.minimumHighTimeNs}
              set={(value) =>
                setInput((current) => ({
                  ...current,
                  customLimits: {
                    ...current.customLimits!,
                    minimumHighTimeNs: value ?? 0,
                  },
                }))
              }
            />
            <NumberField
              label="自定义最小数据建立 ns"
              value={input.customLimits.minimumDataSetupTimeNs}
              set={(value) =>
                setInput((current) => ({
                  ...current,
                  customLimits: {
                    ...current.customLimits!,
                    minimumDataSetupTimeNs: value ?? 0,
                  },
                }))
              }
            />
          </div>
        )}
      </section>
      <section className="rounded border border-[#30363d] p-3">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="mr-auto">
            <h3 className="text-xs font-semibold text-blue-300">
              器件 VOL / IOL 保证值
            </h3>
            <p className="mt-1 text-[9px] text-gray-600">
              请使用数据手册保证值，而不是典型值；最多 64 个器件。
            </p>
          </div>
          <label className="flex cursor-pointer items-center gap-1 rounded border border-[#30363d] px-2 py-1 text-[10px]">
            <Upload size={11} />
            导入器件 CSV
            <input
              aria-label="导入 I2C 器件 CSV"
              type="file"
              accept=".csv,text/csv"
              onChange={importCsv}
              className="hidden"
            />
          </label>
          <button
            onClick={() =>
              downloadBrowserText(
                I2C_DEVICE_CSV_TEMPLATE,
                "i2c-device-template.csv",
                "text/csv;charset=utf-8",
              )
            }
            className="rounded border border-[#30363d] px-2 py-1 text-[10px]"
          >
            下载模板
          </button>
          <button
            onClick={() =>
              setInput((current) => ({
                ...current,
                devices: [
                  ...current.devices,
                  {
                    id: id(),
                    name: "新器件",
                    lowLevelMaximumV: 0.4,
                    sinkCurrentA: 0.003,
                  },
                ],
              }))
            }
            className="flex items-center gap-1 text-[10px] text-blue-300"
          >
            <Plus size={11} />
            添加器件
          </button>
        </div>
        <div className="overflow-auto">
          <table className="w-full min-w-[680px] text-left text-[10px]">
            <thead className="text-gray-600">
              <tr>
                <th>名称</th>
                <th>ID</th>
                <th>VOL 最大 V</th>
                <th>保证灌电流 A</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {input.devices.map((device, index) => (
                <tr
                  key={`${device.id}-${index}`}
                  className="border-t border-[#30363d]/60"
                >
                  <td className="py-2 pr-2">
                    <input
                      aria-label={`器件 ${index + 1} 名称`}
                      value={device.name}
                      onChange={(event) =>
                        updateDevice(index, { name: event.target.value })
                      }
                      className="field"
                    />
                  </td>
                  <td>
                    <input
                      aria-label={`器件 ${index + 1} ID`}
                      value={device.id}
                      onChange={(event) =>
                        updateDevice(index, { id: event.target.value })
                      }
                      className="field font-mono"
                    />
                  </td>
                  <td>
                    <input
                      aria-label={`器件 ${index + 1} VOL`}
                      type="number"
                      step="any"
                      value={device.lowLevelMaximumV}
                      onChange={(event) =>
                        updateDevice(index, {
                          lowLevelMaximumV: Number(event.target.value),
                        })
                      }
                      className="field"
                    />
                  </td>
                  <td>
                    <input
                      aria-label={`器件 ${index + 1} 灌电流`}
                      type="number"
                      step="any"
                      value={device.sinkCurrentA}
                      onChange={(event) =>
                        updateDevice(index, {
                          sinkCurrentA: Number(event.target.value),
                        })
                      }
                      className="field"
                    />
                  </td>
                  <td>
                    <button
                      aria-label={`删除器件 ${index + 1}`}
                      onClick={() =>
                        setInput((current) => ({
                          ...current,
                          devices: current.devices.filter(
                            (_, itemIndex) => itemIndex !== index,
                          ),
                        }))
                      }
                      className="px-2 text-gray-500 hover:text-red-300"
                    >
                      <Trash2 size={13} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {diagnostics.length > 0 && (
          <details className="mt-3 rounded border border-orange-500/20 p-2">
            <summary className="cursor-pointer text-[10px] text-orange-300">
              CSV 隔离行 {diagnostics.length} 条
            </summary>
            <div className="mt-2 max-h-36 overflow-auto text-[9px] text-gray-500">
              {diagnostics.map((item) => (
                <p key={`${item.line}-${item.code}`}>
                  第 {item.line} 行 · {item.code} · {item.message}
                </p>
              ))}
            </div>
          </details>
        )}
      </section>
      <section className="rounded border border-[#30363d] p-3">
        <h3 className="text-xs font-semibold text-blue-300">
          可选波形实测证据
        </h3>
        <p className="mb-3 mt-1 text-[9px] text-gray-600">
          可从示波器或逻辑分析仪填写；留空时计算结论明确标记为未实测。
        </p>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          <NumberField
            label="实测上升时间 ns"
            value={measured.riseTimeNs}
            optional
            set={(value) =>
              setInput((current) => ({
                ...current,
                measured: { ...current.measured, riseTimeNs: value },
              }))
            }
          />
          <NumberField
            label="实测低电平时间 ns"
            value={measured.lowTimeNs}
            optional
            set={(value) =>
              setInput((current) => ({
                ...current,
                measured: { ...current.measured, lowTimeNs: value },
              }))
            }
          />
          <NumberField
            label="实测高电平时间 ns"
            value={measured.highTimeNs}
            optional
            set={(value) =>
              setInput((current) => ({
                ...current,
                measured: { ...current.measured, highTimeNs: value },
              }))
            }
          />
          <NumberField
            label="实测数据建立时间 ns"
            value={measured.dataSetupTimeNs}
            optional
            set={(value) =>
              setInput((current) => ({
                ...current,
                measured: { ...current.measured, dataSetupTimeNs: value },
              }))
            }
          />
        </div>
      </section>
      {notice && (
        <p
          role={notice.kind === "error" ? "alert" : "status"}
          className={`rounded border px-3 py-2 text-xs ${notice.kind === "error" ? "border-red-500/20 bg-red-500/5 text-red-300" : "border-green-500/20 bg-green-500/5 text-green-300"}`}
        >
          {notice.message}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          onClick={calculate}
          disabled={busy}
          className="rounded bg-blue-600 px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
        >
          {busy ? "计算中…" : "计算上拉与时序裕量"}
        </button>
        {analysis && (
          <>
            <button
              onClick={() => exportResult("json")}
              className="flex items-center gap-1 rounded border border-[#30363d] px-3 py-2 text-xs"
            >
              <Download size={12} />
              JSON 证据
            </button>
            <button
              onClick={() => exportResult("csv")}
              className="flex items-center gap-1 rounded border border-[#30363d] px-3 py-2 text-xs"
            >
              <Download size={12} />
              结论 CSV
            </button>
            <button
              onClick={() => exportResult("md")}
              className="flex items-center gap-1 rounded border border-[#30363d] px-3 py-2 text-xs"
            >
              <Download size={12} />
              Markdown 报告
            </button>
          </>
        )}
      </div>
      {analysis && (
        <section className="space-y-3 rounded border border-[#30363d] p-3">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-xs font-semibold text-gray-200">分析结果</h3>
            <span
              className={`text-xs font-semibold ${colors[analysis.overallStatus]}`}
            >
              {analysis.overallStatus.toUpperCase()}
            </span>
            <code className="ml-auto text-[9px] text-gray-600">
              算法 {analysis.algorithmId} v{analysis.algorithmVersion} · 输入{" "}
              {analysis.inputDigest.slice(0, 12)}…
            </code>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {[
              [
                "上拉允许范围",
                `${analysis.result.resistanceMinimumOhm?.toFixed(1) ?? "未知"} ～ ${analysis.result.resistanceMaximumOhm.toFixed(1)} Ω`,
              ],
              [
                "选定电阻范围",
                `${analysis.result.selectedResistanceMinimumOhm.toFixed(1)} ～ ${analysis.result.selectedResistanceMaximumOhm.toFixed(1)} Ω`,
              ],
              [
                "最坏计算上升时间",
                analysis.result.worstRiseTimeNs === null
                  ? "高电平阈值不可达"
                  : `${analysis.result.worstRiseTimeNs.toFixed(2)} ns`,
              ],
              [
                "最大低电平电流",
                `${(analysis.result.lowLevelCurrentMaximumA * 1000).toFixed(3)} mA`,
              ],
            ].map(([label, value]) => (
              <div key={label} className="rounded bg-[#0d1117] px-3 py-2">
                <span className="block text-[9px] text-gray-600">{label}</span>
                <code className="text-xs text-gray-200">{value}</code>
              </div>
            ))}
          </div>
          <div className="space-y-2">
            {analysis.findings.map((item, index) => (
              <div
                key={`${item.code}-${index}`}
                className="rounded bg-[#0d1117] px-3 py-2 text-[10px]"
              >
                <span className={`mr-2 font-semibold ${colors[item.status]}`}>
                  {item.status}
                </span>
                <b className="text-gray-300">{item.title}</b>
                <p className="mt-1 text-gray-600">
                  {item.code} · {item.basis} · 可信度 {item.confidence}
                </p>
              </div>
            ))}
          </div>
          <details className="text-[10px] text-gray-600">
            <summary className="cursor-pointer">假设与能力边界</summary>
            <ul className="mt-2 list-disc space-y-1 pl-4">
              {[...analysis.assumptions, ...analysis.boundaries].map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </details>
        </section>
      )}
    </div>
  );
}

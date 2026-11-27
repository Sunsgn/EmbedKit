import { useState, type ChangeEvent, type ReactNode } from "react";
import { Download, Plus, Save, Trash2, Upload } from "lucide-react";
import { downloadBrowserText } from "../../services/browserDownload";
import {
  analyzeBatteryBudget,
  type BatteryBudgetInput,
  type BatteryLoadInput,
  type BatteryRailInput,
} from "./batteryBudget";
import {
  BATTERY_CSV_MAX_BYTES,
  BATTERY_LOAD_CSV_TEMPLATE,
  batteryBudgetJson,
  batteryBudgetLoadsCsv,
  batteryBudgetMarkdown,
  mergeImportedBatteryLoads,
  parseBatteryLoadsCsv,
  type BatteryCsvDiagnostic,
} from "./batteryBudgetIo";
import {
  deleteBatteryBudgetPreset,
  importBatteryBudgetInput,
  listBatteryBudgetPresets,
  saveBatteryBudgetPreset,
  type BatteryBudgetPreset,
} from "./batteryBudgetStorage";

type Analysis = Awaited<ReturnType<typeof analyzeBatteryBudget>>;
type Notice = { kind: "error" | "success"; message: string } | null;

const initialInput = (): BatteryBudgetInput => ({
  name: "低功耗设备",
  targetRuntimeDays: 365,
  pack: {
    cellCapacityAh: 2.4,
    cellNominalVoltageV: 3.6,
    cellLowSocVoltageV: 3,
    deviceMinimumVoltageV: 2.7,
    cellResistanceTypicalOhm: 0.15,
    cellResistanceMaximumOhm: 0.35,
    seriesCells: 1,
    parallelCells: 1,
    monthlySelfDischargeFraction: 0.01,
    capacityFactors: [
      { id: "temperature", label: "温度与老化", typical: 0.9, minimum: 0.7 },
    ],
  },
  rails: [
    {
      id: "rail-3v3",
      name: "3.3 V 电源轨",
      kind: "dc-dc",
      outputVoltageV: 3.3,
      efficiencyTypical: 0.9,
      efficiencyMinimum: 0.8,
      quiescentCurrentTypicalA: 0.000005,
      quiescentCurrentMaximumA: 0.000015,
      enabledFraction: 1,
    },
  ],
  loads: [
    {
      id: "sleep",
      name: "系统休眠",
      inputMode: "rail-current",
      railId: "rail-3v3",
      contributionMode: "total-state",
      exclusiveGroupId: "system-mode",
      schedule: { kind: "duty", fraction: 0.999 },
      currentTypicalA: 0.00001,
      currentMaximumA: 0.00002,
    },
    {
      id: "active",
      name: "采集与发送",
      inputMode: "rail-current",
      railId: "rail-3v3",
      contributionMode: "total-state",
      exclusiveGroupId: "system-mode",
      schedule: { kind: "duty", fraction: 0.001 },
      currentTypicalA: 0.018,
      currentMaximumA: 0.12,
    },
  ],
  peakScenarios: [
    { id: "radio-peak", name: "无线发送峰值", loadIds: ["active"] },
  ],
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
  onChange,
  optional = false,
}: {
  label: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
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
        onChange(
          event.target.value === "" && optional
            ? undefined
            : Number(event.target.value),
        )
      }
      className="field mt-1"
    />
  </Field>
);

const statusColor: Record<string, string> = {
  passed: "text-green-400",
  marginal: "text-yellow-400",
  failed: "text-red-400",
  unknown: "text-orange-300",
  error: "text-red-400",
};

function uniqueId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

export default function BatteryBudgetTool() {
  const [input, setInput] = useState<BatteryBudgetInput>(initialInput);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [calculating, setCalculating] = useState(false);
  const [presetId, setPresetId] = useState("");
  const [presetName, setPresetName] = useState("");
  const [presets, setPresets] = useState<BatteryBudgetPreset[]>(() =>
    listBatteryBudgetPresets(),
  );
  const [csvDiagnostics, setCsvDiagnostics] = useState<BatteryCsvDiagnostic[]>(
    [],
  );
  const [quick, setQuick] = useState({
    capacityMah: 2400,
    voltageV: 3.6,
    sleepCurrentUa: 15,
    activeCurrentMa: 80,
    activeSeconds: 2,
    activeTimesPerDay: 24,
    targetDays: 365,
  });

  const updatePack = <K extends keyof BatteryBudgetInput["pack"]>(
    key: K,
    value: BatteryBudgetInput["pack"][K],
  ) =>
    setInput((current) => ({
      ...current,
      pack: { ...current.pack, [key]: value },
    }));
  const updateRail = (index: number, patch: Partial<BatteryRailInput>) =>
    setInput((current) => ({
      ...current,
      rails: current.rails.map((item, itemIndex) =>
        itemIndex === index ? { ...item, ...patch } : item,
      ),
    }));
  const updateLoad = (index: number, patch: Partial<BatteryLoadInput>) =>
    setInput((current) => ({
      ...current,
      loads: current.loads.map((item, itemIndex) =>
        itemIndex === index ? { ...item, ...patch } : item,
      ),
    }));

  const calculate = async () => {
    setCalculating(true);
    setNotice(null);
    try {
      setAnalysis(await analyzeBatteryBudget(input));
      setNotice({
        kind: "success",
        message: "已按当前输入重新计算并生成可审计结果。",
      });
    } catch (reason) {
      setAnalysis(null);
      setNotice({
        kind: "error",
        message: reason instanceof Error ? reason.message : String(reason),
      });
    } finally {
      setCalculating(false);
    }
  };

  const calculateQuick = async () => {
    setCalculating(true);
    setNotice(null);
    try {
      if (
        Object.values(quick).some(
          (value) => !Number.isFinite(value) || value < 0,
        )
      ) {
        throw new Error("快速估算参数必须是大于或等于 0 的有限数。");
      }
      if (
        quick.capacityMah <= 0 ||
        quick.voltageV <= 0 ||
        quick.targetDays <= 0
      ) {
        throw new Error("电池容量、电压和目标续航必须大于 0。");
      }
      const activeFraction =
        (quick.activeSeconds * quick.activeTimesPerDay) / 86400;
      if (activeFraction > 1)
        throw new Error("每天工作总时间不能超过 24 小时。");
      const next: BatteryBudgetInput = {
        ...input,
        targetRuntimeDays: quick.targetDays,
        pack: {
          ...input.pack,
          cellCapacityAh: quick.capacityMah / 1000,
          cellNominalVoltageV: quick.voltageV,
          seriesCells: 1,
          parallelCells: 1,
        },
        rails: [],
        loads: [
          {
            id: "quick-sleep",
            name: "休眠",
            inputMode: "battery-current",
            contributionMode: "total-state",
            exclusiveGroupId: "quick-mode",
            schedule: { kind: "duty", fraction: 1 - activeFraction },
            currentTypicalA: quick.sleepCurrentUa / 1_000_000,
            currentMaximumA: quick.sleepCurrentUa / 1_000_000,
          },
          {
            id: "quick-active",
            name: "工作",
            inputMode: "battery-current",
            contributionMode: "total-state",
            exclusiveGroupId: "quick-mode",
            schedule: { kind: "duty", fraction: activeFraction },
            currentTypicalA: quick.activeCurrentMa / 1000,
            currentMaximumA: quick.activeCurrentMa / 1000,
          },
        ],
        peakScenarios: [
          {
            id: "quick-active-peak",
            name: "工作电流峰值",
            loadIds: ["quick-active"],
          },
        ],
      };
      const result = await analyzeBatteryBudget(next);
      setInput(next);
      setAnalysis(result);
      setNotice({
        kind: "success",
        message:
          "快速估算完成；需要考虑电源效率或多种工作状态时再展开高级设置。",
      });
    } catch (reason) {
      setAnalysis(null);
      setNotice({
        kind: "error",
        message: reason instanceof Error ? reason.message : String(reason),
      });
    } finally {
      setCalculating(false);
    }
  };

  const importLoads = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      if (file.size > BATTERY_CSV_MAX_BYTES) {
        throw new Error(
          `负载 CSV 超过 ${BATTERY_CSV_MAX_BYTES / 1024} KiB 上限`,
        );
      }
      const parsed = parseBatteryLoadsCsv(await file.text());
      setInput((current) => mergeImportedBatteryLoads(current, parsed.loads));
      setCsvDiagnostics(parsed.diagnostics);
      setAnalysis(null);
      setNotice({
        kind: parsed.diagnostics.length ? "error" : "success",
        message: `已导入 ${parsed.loads.length} 项负载；隔离 ${parsed.diagnostics.length} 行。`,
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
      const next = importBatteryBudgetInput(
        JSON.parse(await file.text()) as unknown,
      );
      await analyzeBatteryBudget(next);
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

  const savePreset = async () => {
    try {
      const saved = await saveBatteryBudgetPreset(
        presetName || input.name,
        input,
        localStorage,
        presetId || undefined,
      );
      setPresetId(saved.id);
      setPresetName(saved.name);
      setPresets(listBatteryBudgetPresets());
      setNotice({ kind: "success", message: `已保存方案“${saved.name}”。` });
    } catch (reason) {
      setNotice({
        kind: "error",
        message: reason instanceof Error ? reason.message : String(reason),
      });
    }
  };

  const loadPreset = (id: string) => {
    const selected = presets.find((item) => item.id === id);
    setPresetId(id);
    if (!selected) return;
    setInput(structuredClone(selected.input));
    setPresetName(selected.name);
    setAnalysis(null);
    setNotice({
      kind: "success",
      message: `已恢复方案“${selected.name}”，请重新计算。`,
    });
  };

  const removePreset = () => {
    if (!presetId) return;
    deleteBatteryBudgetPreset(presetId);
    setPresets(listBatteryBudgetPresets());
    setPresetId("");
    setPresetName("");
    setNotice({ kind: "success", message: "已删除所选本地方案。" });
  };

  const exportResult = (format: "json" | "csv" | "md") => {
    if (!analysis) return;
    const output =
      format === "json"
        ? batteryBudgetJson(analysis)
        : format === "csv"
          ? batteryBudgetLoadsCsv(analysis)
          : batteryBudgetMarkdown(analysis);
    downloadBrowserText(
      output,
      `battery-budget-${Date.now()}.${format}`,
      format === "json"
        ? "application/json;charset=utf-8"
        : format === "csv"
          ? "text/csv;charset=utf-8"
          : "text/markdown;charset=utf-8",
    );
  };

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
              onChange={(event) => loadPreset(event.target.value)}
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
              maxLength={80}
              placeholder={input.name}
              onChange={(event) => setPresetName(event.target.value)}
              className="field mt-1 min-w-40"
            />
          </Field>
          <button
            onClick={savePreset}
            className="flex items-center gap-1 rounded border border-[#30363d] px-3 py-2 text-xs"
          >
            <Save size={12} />
            保存
          </button>
          <button
            onClick={removePreset}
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
              aria-label="导入电池方案 JSON"
              type="file"
              accept=".json,application/json"
              onChange={importJson}
              className="hidden"
            />
          </label>
        </div>
      </section>

      <section className="rounded border border-blue-500/30 bg-blue-500/5 p-4">
        <div className="mb-3">
          <h3 className="text-sm font-semibold text-blue-200">快速估算</h3>
          <p className="mt-1 text-[11px] leading-5 text-gray-400">
            只需填写电池标签和设备实测电流。电流建议使用万用表或功耗分析仪测得的整机电池侧数值。
          </p>
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-7">
          <NumberField
            label="电池容量 mAh"
            value={quick.capacityMah}
            onChange={(value) =>
              setQuick((current) => ({ ...current, capacityMah: value ?? 0 }))
            }
          />
          <NumberField
            label="电池电压 V"
            value={quick.voltageV}
            onChange={(value) =>
              setQuick((current) => ({ ...current, voltageV: value ?? 0 }))
            }
          />
          <NumberField
            label="休眠电流 μA"
            value={quick.sleepCurrentUa}
            onChange={(value) =>
              setQuick((current) => ({
                ...current,
                sleepCurrentUa: value ?? 0,
              }))
            }
          />
          <NumberField
            label="工作电流 mA"
            value={quick.activeCurrentMa}
            onChange={(value) =>
              setQuick((current) => ({
                ...current,
                activeCurrentMa: value ?? 0,
              }))
            }
          />
          <NumberField
            label="每次工作 秒"
            value={quick.activeSeconds}
            onChange={(value) =>
              setQuick((current) => ({ ...current, activeSeconds: value ?? 0 }))
            }
          />
          <NumberField
            label="每天工作 次"
            value={quick.activeTimesPerDay}
            onChange={(value) =>
              setQuick((current) => ({
                ...current,
                activeTimesPerDay: value ?? 0,
              }))
            }
          />
          <NumberField
            label="目标续航 天"
            value={quick.targetDays}
            onChange={(value) =>
              setQuick((current) => ({ ...current, targetDays: value ?? 0 }))
            }
          />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            onClick={calculateQuick}
            disabled={calculating}
            className="rounded bg-blue-600 px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
          >
            {calculating ? "计算中…" : "快速计算续航"}
          </button>
          <span className="text-[10px] text-gray-500">
            示例：2400 mAh，休眠 15 μA，每天工作 24 次、每次 2 秒、工作电流 80
            mA。
          </span>
        </div>
      </section>

      <details className="rounded border border-[#30363d] bg-[#0d1117]/30 p-3">
        <summary className="cursor-pointer text-xs font-medium text-gray-300">
          高级工程设置（电源轨、效率、容量降额、多个状态和峰值压降）
        </summary>
        <p className="mt-2 text-[10px] text-gray-600">
          只有在已有数据手册参数或测量数据时才需要填写；快速估算无需展开。
        </p>
        <div className="mt-4 space-y-4">
          <section className="rounded border border-[#30363d] p-3">
            <h3 className="mb-3 text-xs font-semibold text-blue-300">
              电池包与目标
            </h3>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4 lg:grid-cols-6">
              <NumberField
                label="高级目标续航 天"
                value={input.targetRuntimeDays}
                onChange={(value) =>
                  setInput((current) => ({
                    ...current,
                    targetRuntimeDays: value ?? 0,
                  }))
                }
              />
              <NumberField
                label="单体容量 Ah"
                value={input.pack.cellCapacityAh}
                onChange={(value) => updatePack("cellCapacityAh", value ?? 0)}
              />
              <NumberField
                label="单体标称电压 V"
                value={input.pack.cellNominalVoltageV}
                onChange={(value) =>
                  updatePack("cellNominalVoltageV", value ?? 0)
                }
              />
              <NumberField
                label="单体低电量电压 V"
                value={input.pack.cellLowSocVoltageV}
                onChange={(value) => updatePack("cellLowSocVoltageV", value)}
                optional
              />
              <NumberField
                label="设备截止电压 V"
                value={input.pack.deviceMinimumVoltageV}
                onChange={(value) =>
                  updatePack("deviceMinimumVoltageV", value ?? 0)
                }
              />
              <NumberField
                label="单体典型内阻 Ω"
                value={input.pack.cellResistanceTypicalOhm}
                onChange={(value) =>
                  updatePack("cellResistanceTypicalOhm", value)
                }
                optional
              />
              <NumberField
                label="单体最大内阻 Ω"
                value={input.pack.cellResistanceMaximumOhm}
                onChange={(value) =>
                  updatePack("cellResistanceMaximumOhm", value)
                }
                optional
              />
              <NumberField
                label="串联数量"
                value={input.pack.seriesCells}
                onChange={(value) => updatePack("seriesCells", value ?? 0)}
              />
              <NumberField
                label="并联数量"
                value={input.pack.parallelCells}
                onChange={(value) => updatePack("parallelCells", value ?? 0)}
              />
              <NumberField
                label="月自放电比例"
                value={input.pack.monthlySelfDischargeFraction}
                onChange={(value) =>
                  updatePack("monthlySelfDischargeFraction", value ?? 0)
                }
              />
            </div>
            <div className="mt-3 overflow-auto">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[10px] text-gray-500">
                  容量折减因子（0～1，按项相乘）
                </span>
                <button
                  onClick={() =>
                    updatePack("capacityFactors", [
                      ...input.pack.capacityFactors,
                      {
                        id: uniqueId("factor"),
                        label: "新因子",
                        typical: 1,
                        minimum: 1,
                      },
                    ])
                  }
                  className="flex items-center gap-1 text-[10px] text-blue-300"
                >
                  <Plus size={11} />
                  添加
                </button>
              </div>
              {input.pack.capacityFactors.map((factor, index) => (
                <div
                  key={factor.id}
                  className="mb-2 grid min-w-[540px] grid-cols-[1fr_1fr_1fr_auto] gap-2"
                >
                  <input
                    aria-label={`容量因子 ${index + 1} 名称`}
                    value={factor.label}
                    onChange={(event) =>
                      updatePack(
                        "capacityFactors",
                        input.pack.capacityFactors.map((item, itemIndex) =>
                          itemIndex === index
                            ? { ...item, label: event.target.value }
                            : item,
                        ),
                      )
                    }
                    className="field"
                  />
                  <input
                    aria-label={`容量因子 ${index + 1} 典型值`}
                    type="number"
                    step="any"
                    value={factor.typical}
                    onChange={(event) =>
                      updatePack(
                        "capacityFactors",
                        input.pack.capacityFactors.map((item, itemIndex) =>
                          itemIndex === index
                            ? { ...item, typical: Number(event.target.value) }
                            : item,
                        ),
                      )
                    }
                    className="field"
                  />
                  <input
                    aria-label={`容量因子 ${index + 1} 最小值`}
                    type="number"
                    step="any"
                    value={factor.minimum}
                    onChange={(event) =>
                      updatePack(
                        "capacityFactors",
                        input.pack.capacityFactors.map((item, itemIndex) =>
                          itemIndex === index
                            ? { ...item, minimum: Number(event.target.value) }
                            : item,
                        ),
                      )
                    }
                    className="field"
                  />
                  <button
                    aria-label={`删除容量因子 ${index + 1}`}
                    onClick={() =>
                      updatePack(
                        "capacityFactors",
                        input.pack.capacityFactors.filter(
                          (_, itemIndex) => itemIndex !== index,
                        ),
                      )
                    }
                    className="px-2 text-gray-500 hover:text-red-300"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded border border-[#30363d] p-3">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h3 className="text-xs font-semibold text-blue-300">电源轨</h3>
                <p className="mt-1 text-[9px] text-gray-600">
                  静态电流按电池侧输入电流计；DC-DC 负载按输出功率/效率折算。
                </p>
              </div>
              <button
                onClick={() =>
                  setInput((current) => ({
                    ...current,
                    rails: [
                      ...current.rails,
                      {
                        id: uniqueId("rail"),
                        name: "新电源轨",
                        kind: "ldo",
                        outputVoltageV: 3.3,
                        quiescentCurrentTypicalA: 0,
                        quiescentCurrentMaximumA: 0,
                        enabledFraction: 1,
                      },
                    ],
                  }))
                }
                className="flex items-center gap-1 text-[10px] text-blue-300"
              >
                <Plus size={11} />
                添加电源轨
              </button>
            </div>
            <div className="overflow-auto">
              <table className="w-full min-w-[980px] text-left text-[10px]">
                <thead className="text-gray-600">
                  <tr>
                    <th>名称 / ID</th>
                    <th>类型</th>
                    <th>输出 V</th>
                    <th>效率 典型/最低</th>
                    <th>静态电流 A 典型/最大</th>
                    <th>使能占比</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {input.rails.map((rail, index) => (
                    <tr key={rail.id} className="border-t border-[#30363d]/60">
                      <td className="py-2 pr-2">
                        <input
                          aria-label={`电源轨 ${index + 1} 名称`}
                          value={rail.name}
                          onChange={(event) =>
                            updateRail(index, { name: event.target.value })
                          }
                          className="field"
                        />
                        <input
                          aria-label={`电源轨 ${index + 1} ID`}
                          value={rail.id}
                          onChange={(event) =>
                            updateRail(index, { id: event.target.value })
                          }
                          className="field mt-1 font-mono"
                        />
                      </td>
                      <td>
                        <select
                          aria-label={`电源轨 ${index + 1} 类型`}
                          value={rail.kind}
                          onChange={(event) =>
                            updateRail(index, {
                              kind: event.target
                                .value as BatteryRailInput["kind"],
                            })
                          }
                          className="field"
                        >
                          <option value="direct">直连</option>
                          <option value="ldo">LDO</option>
                          <option value="dc-dc">DC-DC</option>
                        </select>
                      </td>
                      <td>
                        <input
                          aria-label={`电源轨 ${index + 1} 输出电压`}
                          type="number"
                          step="any"
                          value={rail.outputVoltageV}
                          onChange={(event) =>
                            updateRail(index, {
                              outputVoltageV: Number(event.target.value),
                            })
                          }
                          className="field"
                        />
                      </td>
                      <td>
                        <div className="flex gap-1">
                          <input
                            aria-label={`电源轨 ${index + 1} 典型效率`}
                            type="number"
                            step="any"
                            disabled={rail.kind !== "dc-dc"}
                            value={rail.efficiencyTypical ?? ""}
                            onChange={(event) =>
                              updateRail(index, {
                                efficiencyTypical: Number(event.target.value),
                              })
                            }
                            className="field"
                          />
                          <input
                            aria-label={`电源轨 ${index + 1} 最低效率`}
                            type="number"
                            step="any"
                            disabled={rail.kind !== "dc-dc"}
                            value={rail.efficiencyMinimum ?? ""}
                            onChange={(event) =>
                              updateRail(index, {
                                efficiencyMinimum: Number(event.target.value),
                              })
                            }
                            className="field"
                          />
                        </div>
                      </td>
                      <td>
                        <div className="flex gap-1">
                          <input
                            aria-label={`电源轨 ${index + 1} 典型静态电流`}
                            type="number"
                            step="any"
                            value={rail.quiescentCurrentTypicalA}
                            onChange={(event) =>
                              updateRail(index, {
                                quiescentCurrentTypicalA: Number(
                                  event.target.value,
                                ),
                              })
                            }
                            className="field"
                          />
                          <input
                            aria-label={`电源轨 ${index + 1} 最大静态电流`}
                            type="number"
                            step="any"
                            value={rail.quiescentCurrentMaximumA}
                            onChange={(event) =>
                              updateRail(index, {
                                quiescentCurrentMaximumA: Number(
                                  event.target.value,
                                ),
                              })
                            }
                            className="field"
                          />
                        </div>
                      </td>
                      <td>
                        <input
                          aria-label={`电源轨 ${index + 1} 使能占比`}
                          type="number"
                          step="any"
                          value={rail.enabledFraction}
                          onChange={(event) =>
                            updateRail(index, {
                              enabledFraction: Number(event.target.value),
                            })
                          }
                          className="field"
                        />
                      </td>
                      <td>
                        <button
                          aria-label={`删除电源轨 ${index + 1}`}
                          onClick={() =>
                            setInput((current) => ({
                              ...current,
                              rails: current.rails.filter(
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
          </section>

          <section className="rounded border border-[#30363d] p-3">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <div className="mr-auto">
                <h3 className="text-xs font-semibold text-blue-300">
                  负载与运行状态
                </h3>
                <p className="mt-1 text-[9px] text-gray-600">
                  电池侧电流不应包含已单独填写的电源轨静态电流；total-state
                  同组占比必须≤100%。最多 256 项。
                </p>
              </div>
              <label className="flex cursor-pointer items-center gap-1 rounded border border-[#30363d] px-2 py-1 text-[10px]">
                <Upload size={11} />
                导入负载 CSV
                <input
                  aria-label="导入负载 CSV"
                  type="file"
                  accept=".csv,text/csv"
                  onChange={importLoads}
                  className="hidden"
                />
              </label>
              <button
                onClick={() =>
                  downloadBrowserText(
                    BATTERY_LOAD_CSV_TEMPLATE,
                    "battery-load-template.csv",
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
                    loads: [
                      ...current.loads,
                      {
                        id: uniqueId("load"),
                        name: "新负载",
                        inputMode: current.rails.length
                          ? "rail-current"
                          : "battery-current",
                        railId: current.rails[0]?.id,
                        contributionMode: "incremental-load",
                        schedule: { kind: "continuous" },
                        currentTypicalA: 0,
                        currentMaximumA: 0,
                      },
                    ],
                  }))
                }
                className="flex items-center gap-1 text-[10px] text-blue-300"
              >
                <Plus size={11} />
                添加负载
              </button>
            </div>
            <div className="overflow-auto">
              <table className="w-full min-w-[1200px] text-left text-[10px]">
                <thead className="text-gray-600">
                  <tr>
                    <th>名称 / ID</th>
                    <th>输入位置 / 电源轨</th>
                    <th>贡献模式 / 互斥组</th>
                    <th>调度</th>
                    <th>调度参数</th>
                    <th>电流 A 典型/最大</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {input.loads.map((load, index) => (
                    <tr
                      key={`${load.id}-${index}`}
                      className="border-t border-[#30363d]/60"
                    >
                      <td className="py-2 pr-2">
                        <input
                          aria-label={`负载 ${index + 1} 名称`}
                          value={load.name}
                          onChange={(event) =>
                            updateLoad(index, { name: event.target.value })
                          }
                          className="field"
                        />
                        <input
                          aria-label={`负载 ${index + 1} ID`}
                          value={load.id}
                          onChange={(event) =>
                            updateLoad(index, { id: event.target.value })
                          }
                          className="field mt-1 font-mono"
                        />
                      </td>
                      <td>
                        <select
                          aria-label={`负载 ${index + 1} 输入位置`}
                          value={load.inputMode}
                          onChange={(event) =>
                            updateLoad(index, {
                              inputMode: event.target
                                .value as BatteryLoadInput["inputMode"],
                            })
                          }
                          className="field"
                        >
                          <option value="battery-current">电池侧电流</option>
                          <option value="rail-current">电源轨侧电流</option>
                        </select>
                        <select
                          aria-label={`负载 ${index + 1} 电源轨`}
                          value={load.railId ?? ""}
                          disabled={load.inputMode !== "rail-current"}
                          onChange={(event) =>
                            updateLoad(index, {
                              railId: event.target.value || undefined,
                            })
                          }
                          className="field mt-1"
                        >
                          <option value="">未选择</option>
                          {input.rails.map((rail) => (
                            <option key={rail.id} value={rail.id}>
                              {rail.name} · {rail.id}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <select
                          aria-label={`负载 ${index + 1} 贡献模式`}
                          value={load.contributionMode}
                          onChange={(event) =>
                            updateLoad(index, {
                              contributionMode: event.target
                                .value as BatteryLoadInput["contributionMode"],
                            })
                          }
                          className="field"
                        >
                          <option value="total-state">完整状态电流</option>
                          <option value="incremental-load">增量负载电流</option>
                        </select>
                        <input
                          aria-label={`负载 ${index + 1} 互斥组`}
                          value={load.exclusiveGroupId ?? ""}
                          disabled={load.contributionMode !== "total-state"}
                          placeholder="如 system-mode"
                          onChange={(event) =>
                            updateLoad(index, {
                              exclusiveGroupId: event.target.value || undefined,
                            })
                          }
                          className="field mt-1"
                        />
                      </td>
                      <td>
                        <select
                          aria-label={`负载 ${index + 1} 调度类型`}
                          value={load.schedule.kind}
                          onChange={(event) => {
                            const kind = event.target.value;
                            updateLoad(index, {
                              schedule:
                                kind === "continuous"
                                  ? { kind }
                                  : kind === "duty"
                                    ? { kind, fraction: 0.1 }
                                    : {
                                        kind: "event",
                                        durationSeconds: 1,
                                        eventsPerDay: 1,
                                      },
                            });
                          }}
                          className="field"
                        >
                          <option value="continuous">持续</option>
                          <option value="duty">占空比</option>
                          <option value="event">事件/天</option>
                        </select>
                      </td>
                      <td>
                        {load.schedule.kind === "continuous" ? (
                          "100%"
                        ) : load.schedule.kind === "duty" ? (
                          <input
                            aria-label={`负载 ${index + 1} 占空比`}
                            type="number"
                            step="any"
                            value={load.schedule.fraction}
                            onChange={(event) =>
                              updateLoad(index, {
                                schedule: {
                                  kind: "duty",
                                  fraction: Number(event.target.value),
                                },
                              })
                            }
                            className="field"
                          />
                        ) : (
                          <div className="flex gap-1">
                            <input
                              aria-label={`负载 ${index + 1} 单次秒数`}
                              type="number"
                              step="any"
                              value={load.schedule.durationSeconds}
                              onChange={(event) =>
                                updateLoad(index, {
                                  schedule: {
                                    kind: "event",
                                    durationSeconds: Number(event.target.value),
                                    eventsPerDay:
                                      load.schedule.kind === "event"
                                        ? load.schedule.eventsPerDay
                                        : 0,
                                  },
                                })
                              }
                              className="field"
                            />
                            <input
                              aria-label={`负载 ${index + 1} 每日次数`}
                              type="number"
                              step="any"
                              value={load.schedule.eventsPerDay}
                              onChange={(event) =>
                                updateLoad(index, {
                                  schedule: {
                                    kind: "event",
                                    durationSeconds:
                                      load.schedule.kind === "event"
                                        ? load.schedule.durationSeconds
                                        : 0,
                                    eventsPerDay: Number(event.target.value),
                                  },
                                })
                              }
                              className="field"
                            />
                          </div>
                        )}
                      </td>
                      <td>
                        <div className="flex gap-1">
                          <input
                            aria-label={`负载 ${index + 1} 典型电流`}
                            type="number"
                            step="any"
                            value={load.currentTypicalA}
                            onChange={(event) =>
                              updateLoad(index, {
                                currentTypicalA: Number(event.target.value),
                              })
                            }
                            className="field"
                          />
                          <input
                            aria-label={`负载 ${index + 1} 最大电流`}
                            type="number"
                            step="any"
                            value={load.currentMaximumA}
                            onChange={(event) =>
                              updateLoad(index, {
                                currentMaximumA: Number(event.target.value),
                              })
                            }
                            className="field"
                          />
                        </div>
                      </td>
                      <td>
                        <button
                          aria-label={`删除负载 ${index + 1}`}
                          onClick={() =>
                            setInput((current) => ({
                              ...current,
                              loads: current.loads.filter(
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
            {csvDiagnostics.length > 0 && (
              <details className="mt-3 rounded border border-orange-500/20 p-2">
                <summary className="cursor-pointer text-[10px] text-orange-300">
                  CSV 隔离行 {csvDiagnostics.length} 条
                </summary>
                <div className="mt-2 max-h-36 overflow-auto text-[9px] text-gray-500">
                  {csvDiagnostics.map((item) => (
                    <p key={`${item.line}-${item.code}`}>
                      第 {item.line} 行 · {item.code} · {item.message}
                    </p>
                  ))}
                </div>
              </details>
            )}
          </section>

          <section className="rounded border border-[#30363d] p-3">
            <div className="mb-2 flex items-center justify-between">
              <div>
                <h3 className="text-xs font-semibold text-blue-300">
                  峰值并发场景
                </h3>
                <p className="mt-1 text-[9px] text-gray-600">
                  用于低电量电压与最大内阻下的压降检查；负载 ID 以逗号分隔。
                </p>
              </div>
              <button
                onClick={() =>
                  setInput((current) => ({
                    ...current,
                    peakScenarios: [
                      ...current.peakScenarios,
                      { id: uniqueId("peak"), name: "新峰值场景", loadIds: [] },
                    ],
                  }))
                }
                className="flex items-center gap-1 text-[10px] text-blue-300"
              >
                <Plus size={11} />
                添加
              </button>
            </div>
            {input.peakScenarios.map((scenario, index) => (
              <div
                key={scenario.id}
                className="mb-2 grid grid-cols-[1fr_1fr_2fr_auto] gap-2"
              >
                <input
                  aria-label={`峰值场景 ${index + 1} 名称`}
                  value={scenario.name}
                  onChange={(event) =>
                    setInput((current) => ({
                      ...current,
                      peakScenarios: current.peakScenarios.map(
                        (item, itemIndex) =>
                          itemIndex === index
                            ? { ...item, name: event.target.value }
                            : item,
                      ),
                    }))
                  }
                  className="field"
                />
                <input
                  aria-label={`峰值场景 ${index + 1} ID`}
                  value={scenario.id}
                  onChange={(event) =>
                    setInput((current) => ({
                      ...current,
                      peakScenarios: current.peakScenarios.map(
                        (item, itemIndex) =>
                          itemIndex === index
                            ? { ...item, id: event.target.value }
                            : item,
                      ),
                    }))
                  }
                  className="field font-mono"
                />
                <input
                  aria-label={`峰值场景 ${index + 1} 负载 ID`}
                  value={scenario.loadIds.join(", ")}
                  onChange={(event) =>
                    setInput((current) => ({
                      ...current,
                      peakScenarios: current.peakScenarios.map(
                        (item, itemIndex) =>
                          itemIndex === index
                            ? {
                                ...item,
                                loadIds: event.target.value
                                  .split(",")
                                  .map((id) => id.trim())
                                  .filter(Boolean),
                              }
                            : item,
                      ),
                    }))
                  }
                  placeholder="active, sensor"
                  className="field font-mono"
                />
                <button
                  aria-label={`删除峰值场景 ${index + 1}`}
                  onClick={() =>
                    setInput((current) => ({
                      ...current,
                      peakScenarios: current.peakScenarios.filter(
                        (_, itemIndex) => itemIndex !== index,
                      ),
                    }))
                  }
                  className="px-2 text-gray-500 hover:text-red-300"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </section>
        </div>
      </details>

      {notice && (
        <p
          role={notice.kind === "error" ? "alert" : "status"}
          className={`rounded border px-3 py-2 text-xs ${notice.kind === "error" ? "border-red-500/20 bg-red-500/5 text-red-300" : "border-green-500/20 bg-green-500/5 text-green-300"}`}
        >
          {notice.message}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={calculate}
          disabled={calculating}
          className="rounded bg-blue-600 px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
        >
          {calculating ? "计算中…" : "计算功耗与续航"}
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
              负载 CSV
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
            <h3 className="text-xs font-semibold text-gray-200">计算结果</h3>
            <span
              className={`text-xs font-semibold ${statusColor[analysis.overallStatus]}`}
            >
              {analysis.overallStatus.toUpperCase()}
            </span>
            <code
              className="ml-auto text-[9px] text-gray-600"
              title={analysis.inputDigest}
            >
              算法 {analysis.algorithmId} v{analysis.algorithmVersion} · 输入{" "}
              {analysis.inputDigest.slice(0, 12)}…
            </code>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ["额定能量", `${analysis.result.ratedEnergyWh.toFixed(6)} Wh`],
              [
                "典型日耗电",
                `${analysis.result.typicalDailyEnergyWh.toFixed(8)} Wh/天`,
              ],
              [
                "典型续航",
                `${analysis.result.typicalRuntime.days.toFixed(2)} 天`,
              ],
              [
                "最坏续航",
                `${analysis.result.worstRuntime.days.toFixed(2)} 天`,
              ],
            ].map(([label, value]) => (
              <div key={label} className="rounded bg-[#0d1117] px-3 py-2">
                <span className="block text-[9px] text-gray-600">{label}</span>
                <code className="text-xs text-gray-200">{value}</code>
              </div>
            ))}
          </div>
          <div className="overflow-auto rounded border border-[#30363d]">
            <table className="w-full min-w-[650px] text-left text-[10px]">
              <thead className="bg-[#0d1117] text-gray-600">
                <tr>
                  <th className="px-3 py-2">负载</th>
                  <th>活跃占比</th>
                  <th>典型 Wh/天</th>
                  <th>最坏 Wh/天</th>
                  <th>最坏占比</th>
                </tr>
              </thead>
              <tbody>
                {analysis.result.loads.map((item) => (
                  <tr key={item.id} className="border-t border-[#30363d]/60">
                    <td className="px-3 py-2">{item.name}</td>
                    <td>{(item.activeFraction * 100).toFixed(4)}%</td>
                    <td>{item.typicalEnergyWhPerDay.toFixed(8)}</td>
                    <td>{item.worstEnergyWhPerDay.toFixed(8)}</td>
                    <td>{(item.worstShare * 100).toFixed(2)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="space-y-2">
            {analysis.findings.map((item, index) => (
              <div
                key={`${item.code}-${index}`}
                className="rounded bg-[#0d1117] px-3 py-2 text-[10px]"
              >
                <span
                  className={`mr-2 font-semibold ${statusColor[item.status]}`}
                >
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

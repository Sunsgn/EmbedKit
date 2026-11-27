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
  analyzeInterruptBudget,
  type InterruptBudgetInput,
  type InterruptSourceInput,
} from "./interruptBudget";
import {
  INTERRUPT_CSV_MAX_BYTES,
  INTERRUPT_CSV_TEMPLATE,
  importInterruptBudgetInput,
  interruptBudgetCsv,
  interruptBudgetJson,
  interruptBudgetMarkdown,
  mergeInterruptSources,
  normalizeInterruptBudgetInput,
  parseInterruptSourcesCsv,
  type InterruptCsvDiagnostic,
} from "./interruptBudgetIo";
type Analysis = Awaited<ReturnType<typeof analyzeInterruptBudget>>;
type Notice = { kind: "error" | "success"; message: string } | null;
const TOOL_ID = "interrupt-budget";
const initial = (): InterruptBudgetInput => ({
  name: "控制中断预算",
  priorityDirection: "lower-number-higher",
  entryExitOverheadUs: 1,
  globalMaximumDisabledUs: 3,
  requiredCpuHeadroomPercent: 10,
  stackBudgetBytes: 2048,
  baseStackBytes: 256,
  sources: [
    {
      id: "control",
      name: "控制环",
      priority: 1,
      typicalRateHz: 1000,
      maximumRateHz: 1000,
      typicalExecutionUs: 20,
      maximumExecutionUs: 30,
      maximumCriticalSectionUs: 0,
      stackFrameBytes: 256,
      deadlineUs: 500,
    },
  ],
});
const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="text-[10px] text-gray-500">
    {label}
    {children}
  </label>
);
const Num = ({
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
const uid = () => `irq-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
export default function InterruptBudgetTool() {
  const [input, setInput] = useState<InterruptBudgetInput>(initial),
    [analysis, setAnalysis] = useState<Analysis | null>(null),
    [notice, setNotice] = useState<Notice>(null),
    [busy, setBusy] = useState(false),
    [diagnostics, setDiagnostics] = useState<InterruptCsvDiagnostic[]>([]);
  const [presetId, setPresetId] = useState(""),
    [presetName, setPresetName] = useState(""),
    [presets, setPresets] = useState<ToolPreset<InterruptBudgetInput>[]>(() =>
      listToolPresets(TOOL_ID, normalizeInterruptBudgetInput),
    );
  const setNumber = (
    key: keyof InterruptBudgetInput,
    value: number | undefined,
  ) => setInput((current) => ({ ...current, [key]: value ?? 0 }));
  const update = (index: number, patch: Partial<InterruptSourceInput>) =>
    setInput((current) => ({
      ...current,
      sources: current.sources.map((item, itemIndex) =>
        itemIndex === index ? { ...item, ...patch } : item,
      ),
    }));
  const calculate = async () => {
    setBusy(true);
    setNotice(null);
    try {
      setAnalysis(await analyzeInterruptBudget(input));
      setNotice({
        kind: "success",
        message: "已重新计算 CPU、响应时间与栈预算。",
      });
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
      await analyzeInterruptBudget(input);
      const saved = saveToolPreset(
        TOOL_ID,
        presetName || input.name,
        input,
        normalizeInterruptBudgetInput,
        localStorage,
        presetId || undefined,
      );
      setPresetId(saved.id);
      setPresetName(saved.name);
      setPresets(listToolPresets(TOOL_ID, normalizeInterruptBudgetInput));
      setNotice({ kind: "success", message: `已保存方案“${saved.name}”。` });
    } catch (reason) {
      setNotice({
        kind: "error",
        message: reason instanceof Error ? reason.message : String(reason),
      });
    }
  };
  const load = (id: string) => {
    setPresetId(id);
    const selected = presets.find((item) => item.id === id);
    if (!selected) return;
    setInput(structuredClone(selected.value));
    setPresetName(selected.name);
    setAnalysis(null);
  };
  const remove = () => {
    if (!presetId) return;
    deleteToolPreset(TOOL_ID, presetId);
    setPresets(listToolPresets(TOOL_ID, normalizeInterruptBudgetInput));
    setPresetId("");
    setPresetName("");
  };
  const importCsv = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      if (file.size > INTERRUPT_CSV_MAX_BYTES)
        throw new Error("中断源 CSV 超过 256 KiB 上限");
      const parsed = parseInterruptSourcesCsv(await file.text());
      setInput((current) => mergeInterruptSources(current, parsed.sources));
      setDiagnostics(parsed.diagnostics);
      setAnalysis(null);
      setNotice({
        kind: parsed.diagnostics.length ? "error" : "success",
        message: `已导入 ${parsed.sources.length} 个中断源；隔离 ${parsed.diagnostics.length} 行。`,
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
      const next = importInterruptBudgetInput(
        JSON.parse(await file.text()) as unknown,
      );
      await analyzeInterruptBudget(next);
      setInput(next);
      setAnalysis(null);
      setNotice({ kind: "success", message: `已导入方案“${next.name}”。` });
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
        ? interruptBudgetJson(analysis)
        : kind === "csv"
          ? interruptBudgetCsv(analysis)
          : interruptBudgetMarkdown(analysis),
      `interrupt-budget-${Date.now()}.${kind}`,
      kind === "json"
        ? "application/json;charset=utf-8"
        : kind === "csv"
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
              onChange={(event) => setPresetName(event.target.value)}
              className="field mt-1"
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
            className="rounded border border-[#30363d] px-3 py-2 text-xs disabled:opacity-30"
          >
            <Trash2 size={12} />
          </button>
          <label className="flex cursor-pointer items-center gap-1 rounded border border-[#30363d] px-3 py-2 text-xs">
            <Upload size={12} />
            导入 JSON
            <input
              aria-label="导入中断预算 JSON"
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
          调度与栈条件
        </h3>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4 lg:grid-cols-7">
          <Field label="优先级方向">
            <select
              aria-label="优先级方向"
              value={input.priorityDirection}
              onChange={(event) =>
                setInput((current) => ({
                  ...current,
                  priorityDirection: event.target
                    .value as InterruptBudgetInput["priorityDirection"],
                }))
              }
              className="field mt-1"
            >
              <option value="lower-number-higher">数字越小越高</option>
              <option value="higher-number-higher">数字越大越高</option>
            </select>
          </Field>
          <Num
            label="进出开销 μs"
            value={input.entryExitOverheadUs}
            set={(value) => setNumber("entryExitOverheadUs", value)}
          />
          <Num
            label="全局最长关中断 μs"
            value={input.globalMaximumDisabledUs}
            set={(value) => setNumber("globalMaximumDisabledUs", value)}
          />
          <Num
            label="要求 CPU 余量 %"
            value={input.requiredCpuHeadroomPercent}
            set={(value) => setNumber("requiredCpuHeadroomPercent", value)}
          />
          <Num
            label="中断栈预算 B"
            value={input.stackBudgetBytes}
            set={(value) => setNumber("stackBudgetBytes", value)}
          />
          <Num
            label="基础栈占用 B"
            value={input.baseStackBytes}
            set={(value) => setNumber("baseStackBytes", value)}
          />
        </div>
      </section>
      <section className="rounded border border-[#30363d] p-3">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="mr-auto">
            <h3 className="text-xs font-semibold text-blue-300">中断源</h3>
            <p className="mt-1 text-[9px] text-gray-600">
              最大频率、WCET、关中断时间和栈帧应来自测量、MAP/ELF 或内核文档。
            </p>
          </div>
          <label className="flex cursor-pointer items-center gap-1 rounded border border-[#30363d] px-2 py-1 text-[10px]">
            <Upload size={11} />
            导入 CSV
            <input
              aria-label="导入中断源 CSV"
              type="file"
              accept=".csv,text/csv"
              onChange={importCsv}
              className="hidden"
            />
          </label>
          <button
            onClick={() =>
              downloadBrowserText(
                INTERRUPT_CSV_TEMPLATE,
                "interrupt-source-template.csv",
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
                sources: [
                  ...current.sources,
                  {
                    id: uid(),
                    name: "新中断",
                    priority: 0,
                    typicalRateHz: 1,
                    maximumRateHz: 1,
                    typicalExecutionUs: 1,
                    maximumExecutionUs: 1,
                    maximumCriticalSectionUs: 0,
                    stackFrameBytes: 0,
                  },
                ],
              }))
            }
            className="flex items-center gap-1 text-[10px] text-blue-300"
          >
            <Plus size={11} />
            添加
          </button>
        </div>
        <div className="overflow-auto">
          <table className="w-full min-w-[1350px] text-left text-[10px]">
            <thead className="text-gray-600">
              <tr>
                <th>名称 / ID</th>
                <th>优先级</th>
                <th>频率 Hz 典型/最大</th>
                <th>执行 μs 典型/最大</th>
                <th>临界区 μs</th>
                <th>栈帧 B</th>
                <th>截止 μs</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {input.sources.map((source, index) => (
                <tr
                  key={`${source.id}-${index}`}
                  className="border-t border-[#30363d]/60"
                >
                  <td className="py-2 pr-2">
                    <input
                      aria-label={`中断 ${index + 1} 名称`}
                      value={source.name}
                      onChange={(event) =>
                        update(index, { name: event.target.value })
                      }
                      className="field"
                    />
                    <input
                      aria-label={`中断 ${index + 1} ID`}
                      value={source.id}
                      onChange={(event) =>
                        update(index, { id: event.target.value })
                      }
                      className="field mt-1 font-mono"
                    />
                  </td>
                  <td>
                    <input
                      aria-label={`中断 ${index + 1} 优先级`}
                      type="number"
                      value={source.priority}
                      onChange={(event) =>
                        update(index, { priority: Number(event.target.value) })
                      }
                      className="field"
                    />
                  </td>
                  <td>
                    <div className="flex gap-1">
                      <input
                        aria-label={`中断 ${index + 1} 典型频率`}
                        type="number"
                        step="any"
                        value={source.typicalRateHz}
                        onChange={(event) =>
                          update(index, {
                            typicalRateHz: Number(event.target.value),
                          })
                        }
                        className="field"
                      />
                      <input
                        aria-label={`中断 ${index + 1} 最大频率`}
                        type="number"
                        step="any"
                        value={source.maximumRateHz}
                        onChange={(event) =>
                          update(index, {
                            maximumRateHz: Number(event.target.value),
                          })
                        }
                        className="field"
                      />
                    </div>
                  </td>
                  <td>
                    <div className="flex gap-1">
                      <input
                        aria-label={`中断 ${index + 1} 典型执行`}
                        type="number"
                        step="any"
                        value={source.typicalExecutionUs}
                        onChange={(event) =>
                          update(index, {
                            typicalExecutionUs: Number(event.target.value),
                          })
                        }
                        className="field"
                      />
                      <input
                        aria-label={`中断 ${index + 1} 最大执行`}
                        type="number"
                        step="any"
                        value={source.maximumExecutionUs}
                        onChange={(event) =>
                          update(index, {
                            maximumExecutionUs: Number(event.target.value),
                          })
                        }
                        className="field"
                      />
                    </div>
                  </td>
                  <td>
                    <input
                      aria-label={`中断 ${index + 1} 临界区`}
                      type="number"
                      step="any"
                      value={source.maximumCriticalSectionUs}
                      onChange={(event) =>
                        update(index, {
                          maximumCriticalSectionUs: Number(event.target.value),
                        })
                      }
                      className="field"
                    />
                  </td>
                  <td>
                    <input
                      aria-label={`中断 ${index + 1} 栈帧`}
                      type="number"
                      value={source.stackFrameBytes}
                      onChange={(event) =>
                        update(index, {
                          stackFrameBytes: Number(event.target.value),
                        })
                      }
                      className="field"
                    />
                  </td>
                  <td>
                    <input
                      aria-label={`中断 ${index + 1} 截止时间`}
                      type="number"
                      step="any"
                      value={source.deadlineUs ?? ""}
                      onChange={(event) =>
                        update(index, {
                          deadlineUs:
                            event.target.value === ""
                              ? undefined
                              : Number(event.target.value),
                        })
                      }
                      className="field"
                    />
                  </td>
                  <td>
                    <button
                      aria-label={`删除中断 ${index + 1}`}
                      onClick={() =>
                        setInput((current) => ({
                          ...current,
                          sources: current.sources.filter(
                            (_, itemIndex) => itemIndex !== index,
                          ),
                        }))
                      }
                      className="text-gray-500 hover:text-red-300"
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
          <p className="mt-2 text-[10px] text-orange-300">
            CSV 隔离行 {diagnostics.length} 条；保留原行与错误码。
          </p>
        )}
      </section>
      {notice && (
        <p
          role={notice.kind === "error" ? "alert" : "status"}
          className={
            notice.kind === "error"
              ? "text-xs text-red-300"
              : "text-xs text-green-300"
          }
        >
          {notice.message}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          onClick={calculate}
          disabled={busy}
          className="rounded bg-blue-600 px-4 py-2 text-xs text-white disabled:opacity-50"
        >
          {busy ? "计算中…" : "计算中断预算"}
        </button>
        {analysis && (
          <>
            <button
              onClick={() => exportResult("json")}
              className="rounded border border-[#30363d] px-3 py-2 text-xs"
            >
              <Download size={12} className="inline" /> JSON
            </button>
            <button
              onClick={() => exportResult("csv")}
              className="rounded border border-[#30363d] px-3 py-2 text-xs"
            >
              CSV
            </button>
            <button
              onClick={() => exportResult("md")}
              className="rounded border border-[#30363d] px-3 py-2 text-xs"
            >
              Markdown
            </button>
          </>
        )}
      </div>
      {analysis && (
        <section className="space-y-3 rounded border border-[#30363d] p-3">
          <div className="flex gap-3">
            <h3 className="text-xs font-semibold">分析结果</h3>
            <span className={colors[analysis.overallStatus]}>
              {analysis.overallStatus.toUpperCase()}
            </span>
            <code className="ml-auto text-[9px] text-gray-600">
              {analysis.algorithmId} v{analysis.algorithmVersion} ·{" "}
              {analysis.inputDigest.slice(0, 12)}…
            </code>
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            {[
              [
                "最坏 CPU 占用",
                `${(analysis.result.maximumCpuUtilization * 100).toFixed(3)}%`,
              ],
              ["保守嵌套栈", `${analysis.result.maximumNestedStackBytes} B`],
              ["栈差额", `${analysis.result.stackMarginBytes} B`],
            ].map(([label, value]) => (
              <div key={label} className="rounded bg-[#0d1117] p-2 text-xs">
                <small className="block text-gray-600">{label}</small>
                {value}
              </div>
            ))}
          </div>
          <div className="overflow-auto">
            <table className="w-full min-w-[620px] text-left text-[10px]">
              <thead>
                <tr>
                  <th>中断</th>
                  <th>阻塞 μs</th>
                  <th>响应 μs</th>
                  <th>截止 μs</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {analysis.result.response.map((item) => (
                  <tr key={item.id} className="border-t border-[#30363d]">
                    <td className="py-2">{item.name}</td>
                    <td>{item.blockingUs.toFixed(3)}</td>
                    <td>{item.responseTimeUs.toFixed(3)}</td>
                    <td>{item.deadlineUs ?? "未填写"}</td>
                    <td className={colors[item.status]}>{item.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {analysis.findings.map((item, index) => (
            <div
              key={`${item.code}-${index}`}
              className="rounded bg-[#0d1117] p-2 text-[10px]"
            >
              <b className={colors[item.status]}>
                {item.status} · {item.title}
              </b>
              <p className="text-gray-600">
                {item.code} · {item.basis}
              </p>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

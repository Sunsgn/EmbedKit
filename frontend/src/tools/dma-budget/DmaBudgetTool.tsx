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
  analyzeDmaBudget,
  type DmaBudgetInput,
  type DmaSourceInput,
} from "./dmaBudget";
import {
  DMA_SOURCE_CSV_MAX_BYTES,
  DMA_SOURCE_CSV_TEMPLATE,
  dmaBudgetCsv,
  dmaBudgetJson,
  dmaBudgetMarkdown,
  importDmaBudgetInput,
  mergeDmaSources,
  normalizeDmaBudgetInput,
  parseDmaSourcesCsv,
  type DmaCsvDiagnostic,
} from "./dmaBudgetIo";
type Analysis = Awaited<ReturnType<typeof analyzeDmaBudget>>;
type Notice = { kind: "error" | "success"; message: string } | null;
const TOOL_ID = "dma-budget";
const initial = (): DmaBudgetInput => ({
  name: "UART RX DMA",
  ringCapacityBytes: 4096,
  alignmentBytes: 32,
  dmaSustainedBytesPerSecond: 10_000_000,
  dmaDescriptorSetupMicroseconds: 2,
  consumerTypicalBytesPerSecond: 400_000,
  consumerMinimumBytesPerSecond: 250_000,
  requiredMarginPercent: 10,
  sources: [
    {
      id: "uart",
      name: "UART RX",
      payloadBytesPerSample: 64,
      framingBytesPerSample: 0,
      samplesPerSecond: 2000,
      maximumAdditionalBurstSamples: 8,
      dmaBlockBytes: 256,
    },
  ],
  peakScenarios: [
    {
      id: "flash",
      name: "Flash 擦除阻塞",
      sourceIds: ["uart"],
      serviceBlackoutMs: 20,
    },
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
  set,
}: {
  label: string;
  value: number;
  set: (value: number) => void;
}) => (
  <Field label={label}>
    <input
      aria-label={label}
      type="number"
      step="any"
      value={value}
      onChange={(event) => set(Number(event.target.value))}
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
const uid = (prefix: string) =>
  `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

export default function DmaBudgetTool() {
  const [input, setInput] = useState<DmaBudgetInput>(initial),
    [analysis, setAnalysis] = useState<Analysis | null>(null),
    [notice, setNotice] = useState<Notice>(null),
    [busy, setBusy] = useState(false),
    [diagnostics, setDiagnostics] = useState<DmaCsvDiagnostic[]>([]);
  const [presetId, setPresetId] = useState(""),
    [presetName, setPresetName] = useState(""),
    [presets, setPresets] = useState<ToolPreset<DmaBudgetInput>[]>(() =>
      listToolPresets(TOOL_ID, normalizeDmaBudgetInput),
    );
  const setNumber = (key: keyof DmaBudgetInput, value: number) =>
    setInput((current) => ({ ...current, [key]: value }));
  const updateSource = (index: number, patch: Partial<DmaSourceInput>) =>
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
      setAnalysis(await analyzeDmaBudget(input));
      setNotice({
        kind: "success",
        message: "已重新计算 DMA、消费带宽和缓冲区容量。",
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
      await analyzeDmaBudget(input);
      const saved = saveToolPreset(
        TOOL_ID,
        presetName || input.name,
        input,
        normalizeDmaBudgetInput,
        localStorage,
        presetId || undefined,
      );
      setPresetId(saved.id);
      setPresetName(saved.name);
      setPresets(listToolPresets(TOOL_ID, normalizeDmaBudgetInput));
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
    setPresets(listToolPresets(TOOL_ID, normalizeDmaBudgetInput));
    setPresetId("");
    setPresetName("");
    setNotice({ kind: "success", message: "已删除所选本地方案。" });
  };
  const importCsv = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      if (file.size > DMA_SOURCE_CSV_MAX_BYTES)
        throw new Error(
          `数据源 CSV 超过 ${DMA_SOURCE_CSV_MAX_BYTES / 1024} KiB 上限`,
        );
      const parsed = parseDmaSourcesCsv(await file.text());
      setInput((current) => mergeDmaSources(current, parsed.sources));
      setDiagnostics(parsed.diagnostics);
      setAnalysis(null);
      setNotice({
        kind: parsed.diagnostics.length ? "error" : "success",
        message: `已导入 ${parsed.sources.length} 个数据源；隔离 ${parsed.diagnostics.length} 行。`,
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
      const next = importDmaBudgetInput(
        JSON.parse(await file.text()) as unknown,
      );
      await analyzeDmaBudget(next);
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
        ? dmaBudgetJson(analysis)
        : kind === "csv"
          ? dmaBudgetCsv(analysis)
          : dmaBudgetMarkdown(analysis),
      `dma-budget-${Date.now()}.${kind}`,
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
              aria-label="导入 DMA 方案 JSON"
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
          缓冲区、DMA 与消费者
        </h3>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4 lg:grid-cols-7">
          <NumberField
            label="环形缓冲区 B"
            value={input.ringCapacityBytes}
            set={(value) => setNumber("ringCapacityBytes", value)}
          />
          <NumberField
            label="对齐字节 B"
            value={input.alignmentBytes}
            set={(value) => setNumber("alignmentBytes", value)}
          />
          <NumberField
            label="DMA 持续带宽 B/s"
            value={input.dmaSustainedBytesPerSecond}
            set={(value) => setNumber("dmaSustainedBytesPerSecond", value)}
          />
          <NumberField
            label="描述符开销 μs"
            value={input.dmaDescriptorSetupMicroseconds}
            set={(value) => setNumber("dmaDescriptorSetupMicroseconds", value)}
          />
          <NumberField
            label="典型消费速度 B/s"
            value={input.consumerTypicalBytesPerSecond}
            set={(value) => setNumber("consumerTypicalBytesPerSecond", value)}
          />
          <NumberField
            label="最低消费速度 B/s"
            value={input.consumerMinimumBytesPerSecond}
            set={(value) => setNumber("consumerMinimumBytesPerSecond", value)}
          />
          <NumberField
            label="要求裕量 %"
            value={input.requiredMarginPercent}
            set={(value) => setNumber("requiredMarginPercent", value)}
          />
        </div>
      </section>
      <section className="rounded border border-[#30363d] p-3">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="mr-auto">
            <h3 className="text-xs font-semibold text-blue-300">数据源</h3>
            <p className="mt-1 text-[9px] text-gray-600">
              额外突发样本按服务中断开始时同时进入缓冲区计算；最多 128 项。
            </p>
          </div>
          <label className="flex cursor-pointer items-center gap-1 rounded border border-[#30363d] px-2 py-1 text-[10px]">
            <Upload size={11} />
            导入 CSV
            <input
              aria-label="导入 DMA 数据源 CSV"
              type="file"
              accept=".csv,text/csv"
              onChange={importCsv}
              className="hidden"
            />
          </label>
          <button
            onClick={() =>
              downloadBrowserText(
                DMA_SOURCE_CSV_TEMPLATE,
                "dma-source-template.csv",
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
                    id: uid("source"),
                    name: "新数据源",
                    payloadBytesPerSample: 1,
                    framingBytesPerSample: 0,
                    samplesPerSecond: 1,
                    maximumAdditionalBurstSamples: 0,
                    dmaBlockBytes: 64,
                  },
                ],
              }))
            }
            className="flex items-center gap-1 text-[10px] text-blue-300"
          >
            <Plus size={11} />
            添加数据源
          </button>
        </div>
        <div className="overflow-auto">
          <table className="w-full min-w-[1050px] text-left text-[10px]">
            <thead className="text-gray-600">
              <tr>
                <th>名称 / ID</th>
                <th>负载 B</th>
                <th>帧开销 B</th>
                <th>样本/s</th>
                <th>额外突发样本</th>
                <th>DMA 块 B</th>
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
                      aria-label={`数据源 ${index + 1} 名称`}
                      value={source.name}
                      onChange={(event) =>
                        updateSource(index, { name: event.target.value })
                      }
                      className="field"
                    />
                    <input
                      aria-label={`数据源 ${index + 1} ID`}
                      value={source.id}
                      onChange={(event) =>
                        updateSource(index, { id: event.target.value })
                      }
                      className="field mt-1 font-mono"
                    />
                  </td>
                  {(
                    [
                      ["负载", "payloadBytesPerSample"],
                      ["帧开销", "framingBytesPerSample"],
                      ["采样率", "samplesPerSecond"],
                      ["额外突发", "maximumAdditionalBurstSamples"],
                      ["DMA 块", "dmaBlockBytes"],
                    ] as const
                  ).map(([label, key]) => (
                    <td key={key}>
                      <input
                        aria-label={`数据源 ${index + 1} ${label}`}
                        type="number"
                        step="any"
                        value={source[key]}
                        onChange={(event) =>
                          updateSource(index, {
                            [key]: Number(event.target.value),
                          })
                        }
                        className="field"
                      />
                    </td>
                  ))}
                  <td>
                    <button
                      aria-label={`删除数据源 ${index + 1}`}
                      onClick={() =>
                        setInput((current) => ({
                          ...current,
                          sources: current.sources.filter(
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
        <div className="mb-2 flex items-center justify-between">
          <div>
            <h3 className="text-xs font-semibold text-blue-300">
              服务中断与并发突发场景
            </h3>
            <p className="mt-1 text-[9px] text-gray-600">
              数据源 ID
              以逗号分隔；中断时间应来自实测调度、Flash、存储或协议栈阻塞。
            </p>
          </div>
          <button
            onClick={() =>
              setInput((current) => ({
                ...current,
                peakScenarios: [
                  ...current.peakScenarios,
                  {
                    id: uid("scenario"),
                    name: "新场景",
                    sourceIds: [],
                    serviceBlackoutMs: 0,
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
        {input.peakScenarios.map((scenario, index) => (
          <div
            key={`${scenario.id}-${index}`}
            className="mb-2 grid min-w-[700px] grid-cols-[1fr_1fr_2fr_1fr_auto] gap-2"
          >
            <input
              aria-label={`场景 ${index + 1} 名称`}
              value={scenario.name}
              onChange={(event) =>
                setInput((current) => ({
                  ...current,
                  peakScenarios: current.peakScenarios.map((item, itemIndex) =>
                    itemIndex === index
                      ? { ...item, name: event.target.value }
                      : item,
                  ),
                }))
              }
              className="field"
            />
            <input
              aria-label={`场景 ${index + 1} ID`}
              value={scenario.id}
              onChange={(event) =>
                setInput((current) => ({
                  ...current,
                  peakScenarios: current.peakScenarios.map((item, itemIndex) =>
                    itemIndex === index
                      ? { ...item, id: event.target.value }
                      : item,
                  ),
                }))
              }
              className="field font-mono"
            />
            <input
              aria-label={`场景 ${index + 1} 数据源 ID`}
              value={scenario.sourceIds.join(", ")}
              onChange={(event) =>
                setInput((current) => ({
                  ...current,
                  peakScenarios: current.peakScenarios.map((item, itemIndex) =>
                    itemIndex === index
                      ? {
                          ...item,
                          sourceIds: event.target.value
                            .split(",")
                            .map((value) => value.trim())
                            .filter(Boolean),
                        }
                      : item,
                  ),
                }))
              }
              className="field font-mono"
            />
            <input
              aria-label={`场景 ${index + 1} 服务中断 ms`}
              type="number"
              step="any"
              value={scenario.serviceBlackoutMs}
              onChange={(event) =>
                setInput((current) => ({
                  ...current,
                  peakScenarios: current.peakScenarios.map((item, itemIndex) =>
                    itemIndex === index
                      ? {
                          ...item,
                          serviceBlackoutMs: Number(event.target.value),
                        }
                      : item,
                  ),
                }))
              }
              className="field"
            />
            <button
              aria-label={`删除场景 ${index + 1}`}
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
          {busy ? "计算中…" : "计算 DMA 与缓冲区预算"}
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
              数据源 CSV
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
                "平均输入",
                `${analysis.result.averageIngressBytesPerSecond.toFixed(2)} B/s`,
              ],
              [
                "DMA 总利用率",
                `${(analysis.result.dmaTotalUtilization * 100).toFixed(3)}%`,
              ],
              [
                "描述符频率",
                `${analysis.result.descriptorsPerSecond.toFixed(3)}/s`,
              ],
              [
                "持续拥塞溢出时间",
                analysis.result.secondsToOverflowFromEmpty === null
                  ? "不会持续积压"
                  : `${analysis.result.secondsToOverflowFromEmpty.toFixed(6)} s`,
              ],
            ].map(([label, value]) => (
              <div key={label} className="rounded bg-[#0d1117] px-3 py-2">
                <span className="block text-[9px] text-gray-600">{label}</span>
                <code className="text-xs text-gray-200">{value}</code>
              </div>
            ))}
          </div>
          <div className="overflow-auto rounded border border-[#30363d]">
            <table className="w-full min-w-[620px] text-left text-[10px]">
              <thead className="bg-[#0d1117] text-gray-600">
                <tr>
                  <th className="px-3 py-2">场景</th>
                  <th>中断 ms</th>
                  <th>所需 B</th>
                  <th>差额 B</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {analysis.result.scenarios.map((item) => (
                  <tr key={item.id} className="border-t border-[#30363d]/60">
                    <td className="px-3 py-2">{item.name}</td>
                    <td>{item.serviceBlackoutMs}</td>
                    <td>{item.requiredBytes}</td>
                    <td>{item.marginBytes}</td>
                    <td className={colors[item.status]}>{item.status}</td>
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

import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ClipboardPaste } from "lucide-react";
import ToolResultRow from "../../features/toolbox/ToolResultRow";
import {
  analyzeHardFault,
  extractHardFaultFrames,
  parseRegister,
} from "./hardfault";
import { downloadBrowserText } from "../../services/browserDownload";

const defaults = {
  r0: "0",
  r1: "0",
  r2: "0",
  r3: "0",
  r12: "0",
  lr: "FFFFFFF9",
  pc: "08001234",
  xpsr: "01000000",
  cfsr: "00000000",
  hfsr: "00000000",
  mmfar: "",
  bfar: "",
};
export default function HardFaultTool() {
  const navigate = useNavigate();
  const [registers, setRegisters] = useState(defaults);
  const [log, setLog] = useState("");
  const [selectedFrame, setSelectedFrame] = useState(0);
  const batch = useMemo(() => {
    if (!log.trim()) return { value: null, error: "" };
    try {
      return { value: extractHardFaultFrames(log), error: "" };
    } catch (error) {
      return {
        value: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }, [log]);
  const extracted = batch.value?.frames[Math.min(selectedFrame, batch.value.frames.length - 1)]?.extraction ?? null;
  const result = useMemo(() => {
    try {
      return {
        value: analyzeHardFault({
          r0: parseRegister(registers.r0),
          r1: parseRegister(registers.r1),
          r2: parseRegister(registers.r2),
          r3: parseRegister(registers.r3),
          r12: parseRegister(registers.r12),
          lr: parseRegister(registers.lr),
          pc: parseRegister(registers.pc),
          xpsr: parseRegister(registers.xpsr),
          cfsr: parseRegister(registers.cfsr),
          hfsr: parseRegister(registers.hfsr),
          ...(registers.mmfar.trim()
            ? { mmfar: parseRegister(registers.mmfar) }
            : {}),
          ...(registers.bfar.trim()
            ? { bfar: parseRegister(registers.bfar) }
            : {}),
        }),
        error: "",
      };
    } catch (error) {
      return {
        value: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }, [registers]);
  const update = (name: keyof typeof defaults, value: string) =>
    setRegisters((current) => ({ ...current, [name]: value }));
  const applyLog = () => {
    if (!extracted) return;
    setRegisters((current) => ({
      ...current,
      ...Object.fromEntries(
        Object.entries(extracted.registers).map(([name, value]) => [
          name,
          value!.toString(16).padStart(8, "0").toUpperCase(),
        ]),
      ),
    }));
  };
  const exportFrames = () => {
    if (!batch.value) return;
    const cell = (value: unknown) => `"${String(value ?? "").replaceAll('"', '""')}"`;
    const rows = batch.value.frames.map(frame => [frame.index, frame.startLine, frame.endLine, frame.extraction.registers.pc === undefined ? "" : `0x${frame.extraction.registers.pc.toString(16).padStart(8, "0").toUpperCase()}`, frame.extraction.registers.lr === undefined ? "" : `0x${frame.extraction.registers.lr.toString(16).padStart(8, "0").toUpperCase()}`, frame.extraction.registers.cfsr === undefined ? "" : `0x${frame.extraction.registers.cfsr.toString(16).padStart(8, "0").toUpperCase()}`, frame.extraction.registers.hfsr === undefined ? "" : `0x${frame.extraction.registers.hfsr.toString(16).padStart(8, "0").toUpperCase()}`, frame.extraction.confidence, frame.extraction.missing.join(";")].map(cell).join(","));
    downloadBrowserText(`\uFEFFframe,startLine,endLine,pc,lr,cfsr,hfsr,confidence,missing\r\n${rows.join("\r\n")}`, `hardfault-frames-${Date.now()}.csv`, "text/csv;charset=utf-8");
  };
  return (
    <>
      <p className="mb-3 text-xs text-gray-500">
        输入异常堆栈和 SCB 寄存器的十六进制值；结论仅依据 Cortex-M
        通用状态位，不替代具体芯片勘误与现场证据。
      </p>
      <section className="mb-4 rounded-xl border border-[#30363d] bg-[#111820] p-3">
        <div className="mb-2 flex items-center gap-2">
          <ClipboardPaste size={14} className="text-purple-400" />
          <b className="text-xs text-gray-300">从调试器或串口故障日志提取</b>
          <span className="text-[10px] text-gray-600">
            本地处理，最大 1 MiB
          </span>
        </div>
        <textarea
          aria-label="HardFault 原始日志"
          value={log}
          onChange={(event) => { setLog(event.target.value); setSelectedFrame(0); }}
          rows={5}
          className="field resize-y font-mono text-[11px]"
          placeholder={
            "粘贴 Keil / IAR / GDB / 串口日志，例如：\nR0=00000001 LR=FFFFFFF9 PC=08001234 xPSR=01000000\nCFSR=00008200 HFSR=40000000 BFAR=20010000"
          }
        />
        {batch.value && batch.value.frames.length > 1 && <div className="mt-2 flex flex-wrap items-center gap-2 rounded border border-blue-500/20 bg-blue-500/5 p-2 text-[10px] text-blue-200"><span>识别 {batch.value.candidateCount} 个异常帧</span><select aria-label="选择异常帧" value={selectedFrame} onChange={event => setSelectedFrame(Number(event.target.value))} className="field max-w-64">{batch.value.frames.map((frame, index) => <option key={frame.index} value={index}>异常帧 {frame.index} · 日志 {frame.startLine}–{frame.endLine} 行 · PC {frame.extraction.registers.pc === undefined ? "缺失" : `0x${frame.extraction.registers.pc.toString(16).padStart(8, "0").toUpperCase()}`}</option>)}</select><button onClick={exportFrames} className="rounded border border-blue-500/30 px-2 py-1">导出异常帧 CSV</button>{batch.value.truncated && <span className="text-yellow-300">达到 100 帧上限，后续帧未载入</span>}</div>}
        {batch.error && (
          <p role="alert" className="mt-2 text-xs text-red-400">
            {batch.error}
          </p>
        )}
        {extracted && (
          <div className="mt-2">
            <div className="flex flex-wrap items-center gap-3 text-[10px] text-gray-500">
              <span>提取 {extracted.evidence.length} 项</span>
              <span>
                置信度{" "}
                <b
                  className={
                    extracted.confidence === "low"
                      ? "text-yellow-400"
                      : "text-green-400"
                  }
                >
                  {extracted.confidence === "high"
                    ? "高"
                    : extracted.confidence === "medium"
                      ? "中"
                      : "低"}
                </b>
              </span>
              <span>未匹配文本行 {extracted.unmatchedLines}</span>
              <button
                onClick={applyLog}
                className="ml-auto rounded border border-purple-500/30 px-2 py-1 text-purple-300"
              >
                应用到寄存器表单
              </button>
            </div>
            {extracted.missing.length > 0 && (
              <p className="mt-2 text-[10px] text-yellow-400">
                日志未提取：
                {extracted.missing
                  .map((item) => item.toUpperCase())
                  .join("、")}
                ；应用时保留表单现值，请人工核对，系统不会猜测。
              </p>
            )}
            {extracted.warnings.map((item) => (
              <p key={item} className="mt-1 text-[10px] text-yellow-400">
                {item}
              </p>
            ))}
            <div className="mt-2 max-h-28 overflow-auto rounded border border-[#30363d]">
              <table className="w-full text-left text-[10px]">
                <thead className="text-gray-600">
                  <tr>
                    <th className="px-2 py-1">寄存器</th>
                    <th>值</th>
                    <th>日志行</th>
                    <th>原始证据</th>
                  </tr>
                </thead>
                <tbody>
                  {extracted.evidence.map((item, index) => (
                    <tr
                      key={`${item.register}-${item.line}-${index}`}
                      className="border-t border-[#30363d]/60"
                    >
                      <td className="px-2 py-1 uppercase">{item.register}</td>
                      <td className="font-mono">
                        0x
                        {item.value.toString(16).padStart(8, "0").toUpperCase()}
                      </td>
                      <td>{item.line}</td>
                      <td className="max-w-80 truncate font-mono text-gray-500">
                        {item.text}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {(Object.keys(defaults) as Array<keyof typeof defaults>).map((name) => (
          <label key={name} className="text-[11px] uppercase text-gray-500">
            {name}
            <input
              aria-label={`寄存器 ${name.toUpperCase()}`}
              value={registers[name]}
              onChange={(event) => update(name, event.target.value)}
              placeholder="HEX"
              className="field mt-1 font-mono"
            />
          </label>
        ))}
      </div>
      {result.error && (
        <p className="mb-3 text-xs text-red-400">{result.error}</p>
      )}
      {result.value && (
        <>
          <div className="mb-3 rounded border border-blue-500/20 bg-blue-500/5 p-3 text-xs text-blue-200">
            {result.value.summary}
          </div>
          <div className="space-y-2">
            {result.value.addresses.map((item) => (
              <ToolResultRow
                key={item.kind}
                label={item.kind}
                value={`0x${item.value.toString(16).padStart(8, "0").toUpperCase()}${item.sourceReady ? "（可用于 ELF 定位）" : ""}`}
              />
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            {result.value.addresses
              .filter((item) => item.sourceReady)
              .map((item) => (
                <Link
                  key={item.kind}
                  to={`/toolbox/elf?address=${encodeURIComponent(`0x${item.value.toString(16).toUpperCase()}`)}&source=hardfault`}
                  className="rounded border border-blue-500/30 bg-blue-500/5 px-3 py-1.5 text-[11px] text-blue-300 hover:bg-blue-500/10"
                >
                  用 ELF 定位 {item.kind}
                </Link>
              ))}
            <button
              onClick={() =>
                navigate("/toolbox/fault-investigation", {
                  state: {
                    rawLog: log,
                    registers: Object.fromEntries(
                      Object.entries(registers)
                        .filter(([, value]) => value.trim())
                        .map(([name, value]) => [name, parseRegister(value)]),
                    ),
                  },
                })
              }
              className="rounded border border-green-500/30 bg-green-500/5 px-3 py-1.5 text-[11px] text-green-300 hover:bg-green-500/10"
            >
              创建故障调查
            </button>
          </div>
          {result.value.findings.map((item) => (
            <div
              key={`${item.register}-${item.bit}`}
              className="mt-2 rounded border border-[#30363d] bg-[#0d1117] p-3"
            >
              <b className="text-xs text-gray-200">
                {item.code} · {item.register}[{item.bit}]
              </b>
              <p className="mt-1 text-xs text-gray-400">{item.detail}</p>
              <p className="mt-1 text-xs text-blue-300">{item.action}</p>
            </div>
          ))}
          {result.value.warnings.map((item) => (
            <p key={item} className="mt-2 text-xs text-yellow-300">
              {item}
            </p>
          ))}
        </>
      )}
    </>
  );
}

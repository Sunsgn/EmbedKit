import { useMemo, useState } from "react";
import { Download, FileUp } from "lucide-react";
import ToolResultRow from "../../features/toolbox/ToolResultRow";
import { downloadBrowserText } from "../../services/browserDownload";
import { decodeSvdRegisterDump, parseSvd, searchSvd, svdDumpCsv } from "./svd";

function hex(value: number, width = 8) {
  return `0x${value.toString(16).padStart(width, "0").toUpperCase()}`;
}
function exportCsv(rows: ReturnType<typeof searchSvd>) {
  const content = [
    "Peripheral,Register,Address,Offset,Size,Access,Reset",
    ...rows.map((item) =>
      [
        item.peripheral,
        item.name,
        hex(item.address),
        hex(item.offset),
        item.size,
        item.access,
        item.resetValue === undefined ? "" : hex(item.resetValue),
      ]
        .map((value) => `"${String(value).replaceAll('"', '""')}"`)
        .join(","),
    ),
  ].join("\r\n");
  const url = URL.createObjectURL(
      new Blob([content], { type: "text/csv;charset=utf-8" }),
    ),
    link = document.createElement("a");
  link.href = url;
  link.download = "svd-registers.csv";
  link.click();
  URL.revokeObjectURL(url);
}
export default function SvdTool() {
  const [source, setSource] = useState(""),
    [fileName, setFileName] = useState(""),
    [query, setQuery] = useState(""),
    [selectedId, setSelectedId] = useState(""),
    [fileError, setFileError] = useState(""),
    [dumpSource, setDumpSource] = useState("");
  const parsed = useMemo(() => {
    if (!source) return { value: null, error: "" };
    try {
      return { value: parseSvd(source), error: "" };
    } catch (error) {
      return {
        value: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }, [source]);
  const results = useMemo(
      () => (parsed.value ? searchSvd(parsed.value, query) : []),
      [parsed.value, query],
    ),
    selected = results.find((item) => item.id === selectedId) ?? results[0];
  const dump = useMemo(() => {
    if (!parsed.value || !dumpSource.trim()) return { value: null, error: "" };
    try { return { value: decodeSvdRegisterDump(parsed.value, dumpSource), error: "" }; }
    catch (reason) { return { value: null, error: reason instanceof Error ? reason.message : String(reason) }; }
  }, [dumpSource, parsed.value]);
  const choose = (file?: File) => {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      setFileError("SVD 文件超过 10 MiB 浏览器解析上限");
      return;
    }
    setFileError("");
    setFileName(file.name);
    void file.text().then(setSource);
  };
  return (
    <>
      {!source && (
        <label className="mb-4 flex min-h-32 cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-[#30363d] bg-[#0d1117] text-sm text-gray-500 hover:border-blue-500/40">
          <FileUp size={22} className="mb-2" />
          选择 CMSIS-SVD 文件，本地解析且不上传
          <input
            aria-label="导入 SVD 文件"
            type="file"
            accept=".svd,.xml,application/xml,text/xml"
            className="hidden"
            onChange={(event) => choose(event.target.files?.[0])}
          />
        </label>
      )}
      {source && (
        <div className="mb-3 flex items-center justify-between rounded border border-[#30363d] px-3 py-2 text-xs text-gray-400">
          <span>
            {fileName} · {parsed.value?.name ?? "解析失败"}
          </span>
          <label className="cursor-pointer text-blue-300">
            更换文件
            <input
              aria-label="更换 SVD 文件"
              type="file"
              accept=".svd,.xml"
              className="hidden"
              onChange={(event) => choose(event.target.files?.[0])}
            />
          </label>
        </div>
      )}
      {(fileError || parsed.error) && (
        <p className="mb-3 text-xs text-red-400">{fileError || parsed.error}</p>
      )}
      {parsed.value && (
        <>
          <div className="mb-3 grid grid-cols-3 gap-2">
            <ToolResultRow
              label="外设"
              value={String(parsed.value.peripherals.length)}
            />
            <ToolResultRow
              label="寄存器"
              value={String(parsed.value.registerCount)}
            />
            <ToolResultRow
              label="字段"
              value={String(parsed.value.fieldCount)}
            />
          </div>
          <div className="mb-3 flex gap-2">
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索外设、寄存器、字段或描述"
              className="field min-w-0 flex-1"
            />
            <button
              onClick={() => exportCsv(results)}
              disabled={!results.length}
              className="flex items-center gap-1 rounded border border-[#30363d] px-3 text-xs text-gray-300 disabled:opacity-40"
            >
              <Download size={13} />
              导出当前结果
            </button>
          </div>
          <p className="mb-2 text-[11px] text-gray-500">
            显示前 200 条匹配结果，共找到 {results.length}
            {results.length === 200 ? "+" : ""} 条
          </p>
          <div className="grid gap-3 lg:grid-cols-[280px_1fr]">
            <div className="max-h-96 overflow-auto rounded border border-[#30363d]">
              {results.map((item) => (
                <button
                  key={item.id}
                  onClick={() => setSelectedId(item.id)}
                  className={`block w-full border-b border-[#21262d] px-3 py-2 text-left text-xs ${selected?.id === item.id ? "bg-blue-500/10 text-blue-200" : "text-gray-400 hover:bg-white/5"}`}
                >
                  <b>
                    {item.peripheral}.{item.name}
                  </b>
                  <span className="mt-1 block font-mono text-[10px] text-gray-600">
                    {hex(item.address)}
                  </span>
                </button>
              ))}
            </div>
            {selected ? (
              <div className="space-y-2">
                <ToolResultRow label="绝对地址" value={hex(selected.address)} />
                <ToolResultRow
                  label="偏移 / 位宽"
                  value={`${hex(selected.offset)} / ${selected.size} bit`}
                />
                <ToolResultRow label="访问属性" value={selected.access} />
                <ToolResultRow
                  label="复位值"
                  value={
                    selected.resetValue === undefined
                      ? "未声明"
                      : hex(selected.resetValue)
                  }
                />
                {selected.description && (
                  <p className="rounded bg-[#0d1117] p-3 text-xs text-gray-400">
                    {selected.description}
                  </p>
                )}
                {selected.fields.map((field) => (
                  <div
                    key={field.name}
                    className="rounded border border-[#30363d] p-3"
                  >
                    <b className="text-xs text-gray-200">
                      {field.name} [{field.bitOffset + field.bitWidth - 1}:
                      {field.bitOffset}]
                    </b>
                    <p className="mt-1 font-mono text-xs text-blue-300">
                      Mask {hex(field.mask)}
                    </p>
                    {field.description && (
                      <p className="mt-1 text-xs text-gray-500">
                        {field.description}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-gray-500">没有匹配寄存器。</p>
            )}
          </div>
          <section className="mt-4 rounded border border-[#30363d] bg-[#0d1117] p-3">
            <div className="flex flex-wrap items-start gap-2"><label className="min-w-[280px] flex-1 text-[10px] text-gray-500">寄存器转储（地址=值或 CSV）<textarea aria-label="SVD 寄存器转储" value={dumpSource} onChange={(event) => setDumpSource(event.target.value)} rows={6} className="field mt-1 resize-y font-mono" placeholder={"0x40020000 = 0x00000005\n或 address,value CSV；最多 1 MiB / 10,000 条"} /></label><button onClick={() => dump.value && downloadBrowserText(`\uFEFF${svdDumpCsv(dump.value)}`, `svd-register-dump-${Date.now()}.csv`, "text/csv;charset=utf-8")} disabled={!dump.value?.rows.length} className="mt-5 flex items-center gap-1 rounded border border-[#30363d] px-3 py-2 text-xs text-gray-300 disabled:opacity-40"><Download size={13} />导出转储 CSV</button></div>
            {dump.error && <p role="alert" className="mt-2 text-xs text-red-300">{dump.error}</p>}
            {dump.value && <><div className="mt-2 flex flex-wrap gap-3 text-[10px] text-gray-500"><span>匹配 {dump.value.rows.length} 条</span><span>坏行/未匹配 {dump.value.diagnostics.length} 条</span>{dump.value.truncated && <span className="text-yellow-300">达到 10,000 条上限</span>}</div>{dump.value.diagnostics.length > 0 && <div className="mt-2 max-h-24 overflow-auto rounded border border-yellow-500/20 p-2 text-[10px] text-yellow-300">{dump.value.diagnostics.slice(0, 100).map((item) => <p key={`${item.line}-${item.text}`}>行 {item.line}：{item.message}</p>)}</div>}<div className="mt-2 max-h-72 overflow-auto rounded border border-[#30363d]"><table className="w-full min-w-[780px] text-left text-[10px]"><thead className="sticky top-0 bg-[#111820] text-gray-600"><tr><th className="p-2">来源行 / 地址</th><th>寄存器</th><th>值 / 访问</th><th>字段</th><th>保留位 / 复位差异</th></tr></thead><tbody>{dump.value.rows.map((row) => <tr key={`${row.line}-${row.address}`} className="border-t border-[#30363d]"><td className="p-2 font-mono">{row.line} · {hex(row.address)}</td><td>{row.register.id}</td><td className="font-mono">{hex(row.value)} · {row.register.access}</td><td>{row.fields.map((field) => `${field.name}=${field.value}`).join("；") || "无字段定义"}</td><td className={row.reservedValue ? "text-yellow-300" : "text-gray-500"}>保留位 {hex(row.reservedValue)} / {row.resetChanged === null ? "无复位值" : row.resetChanged ? "已偏离复位值" : "等于复位值"}</td></tr>)}</tbody></table></div></>}
          </section>
          {parsed.value.warnings.length > 0 && (
            <details className="mt-3 text-xs text-yellow-300">
              <summary>解析警告（{parsed.value.warnings.length}）</summary>
              <ul className="mt-2 list-disc pl-5">
                {parsed.value.warnings.slice(0, 100).map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </>
  );
}

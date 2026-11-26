import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileUp, Play, Save, Square, Trash2 } from 'lucide-react';
import { downloadBrowserText } from '../../services/browserDownload';
import { deleteToolPreset, listToolPresets, saveToolPreset } from '../../services/toolPresetStore';
import { createCommunicationLogHandoff, writeCommunicationLogHandoff } from '../../services/communicationLogHandoff';
import { clearPendingCommunicationCapture, readPendingCommunicationCapture } from '../../services/communicationCapture';
import { MAX_COMMUNICATION_LOG_BYTES, parseCommunicationLogInBackground, type CommunicationLogWorkerResult } from '../../services/communicationLogWorker';
import { inspectCommunicationLog, parseCommunicationCaptureLog, type CommunicationLogParseResult, type CsvLogConfig, type PlainTextLogConfig } from './communicationLog';
import { communicationLogToCsv, communicationLogToHex, communicationLogToMarkdown } from './communicationLogExport';
import { communicationLogSubset, filterCommunicationLogRecords } from './communicationLogFilter';
import { normalizeCommunicationLogPreset, type CommunicationLogPresetConfig } from './communicationLogPreset';

type Mode = 'plain-text' | 'csv';
type Encoding = 'utf-8' | 'gb18030';
const PAGE_SIZE = 200, INSPECTION_CHARS = 64 * 1024;
const column = (value: string) => { const parsed = Number.parseInt(value, 10); return Number.isInteger(parsed) && parsed > 0 ? parsed - 1 : undefined; };
const positive = (value: string) => { const parsed = Number.parseInt(value, 10); return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined; };
const formatBytes = (value: number) => value >= 1024 * 1024 ? `${(value / 1024 / 1024).toFixed(2)} MiB` : value >= 1024 ? `${(value / 1024).toFixed(2)} KiB` : `${value} B`;

export default function CommunicationLogTool() {
  const activeParse = useRef<AbortController | null>(null);
  const [source, setSource] = useState(''), [sourceName, setSourceName] = useState('粘贴文本'), [mode, setMode] = useState<Mode>('plain-text'), [encoding, setEncoding] = useState<Encoding>('utf-8'), [dataMode, setDataMode] = useState<'auto' | 'hex' | 'text'>('auto');
  const [delimiter, setDelimiter] = useState<',' | ';' | '\t'>(','), [hasHeader, setHasHeader] = useState(true), [dataColumn, setDataColumn] = useState('3'), [timestampColumn, setTimestampColumn] = useState('1'), [directionColumn, setDirectionColumn] = useState('2'), [channelColumn, setChannelColumn] = useState('');
  const [result, setResult] = useState<CommunicationLogParseResult | null>(null), [execution, setExecution] = useState<CommunicationLogWorkerResult['execution'] | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [page, setPage] = useState(0);
  const [filterQuery, setFilterQuery] = useState(''), [filterDirection, setFilterDirection] = useState<'all' | 'rx' | 'tx' | 'unknown'>('all'), [filterStatus, setFilterStatus] = useState<'all' | 'valid' | 'warning' | 'invalid'>('all'), [filterData, setFilterData] = useState<'all' | 'hex' | 'text'>('all'), [lineFrom, setLineFrom] = useState(''), [lineTo, setLineTo] = useState('');
  const [presetName, setPresetName] = useState(''), [selectedPresetId, setSelectedPresetId] = useState(''), [presets, setPresets] = useState(() => listToolPresets('communication-log', normalizeCommunicationLogPreset));
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [pendingCapture, setPendingCapture] = useState(readPendingCommunicationCapture);
  useEffect(() => () => activeParse.current?.abort(), []);
  const candidates = useMemo(() => source.trim() ? inspectCommunicationLog(source.slice(0, INSPECTION_CHARS)) : [], [source]);
  const filteredRecords = useMemo(() => result ? filterCommunicationLogRecords(result.records, { query: filterQuery, direction: filterDirection, status: filterStatus, data: filterData, sourceLineFrom: positive(lineFrom), sourceLineTo: positive(lineTo) }) : [], [filterData, filterDirection, filterQuery, filterStatus, lineFrom, lineTo, result]);
  const pageCount = Math.max(1, Math.ceil(filteredRecords.length / PAGE_SIZE)), displayPage = Math.min(page, pageCount - 1), visibleRecords = filteredRecords.slice(displayPage * PAGE_SIZE, (displayPage + 1) * PAGE_SIZE);
  const updateSource = (value: string, name = sourceName) => { setSource(value); setSourceName(name); setResult(null); setExecution(null); setPage(0); setSelectedIds(new Set()); setError(''); };
  const importFile = async (file?: File) => {
    if (!file) return;
    if (file.size > MAX_COMMUNICATION_LOG_BYTES) { setError(`文件超过 ${formatBytes(MAX_COMMUNICATION_LOG_BYTES)} 上限，未读取文件内容`); return; }
    setBusy(true); setError('');
    try { updateSource(new TextDecoder(encoding).decode(await file.arrayBuffer()), file.name); if (/\.csv$/i.test(file.name)) setMode('csv'); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };
  const importCapture = () => {
    if (!pendingCapture) return;
    try { const parsed = parseCommunicationCaptureLog(pendingCapture); setResult(parsed); setSourceName(pendingCapture.endpoint); setSource(''); setExecution(null); setSelectedIds(new Set()); setPage(0); setError(''); clearPendingCommunicationCapture(pendingCapture.id); setPendingCapture(null); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };
  const parse = async () => {
    if (!source.trim()) { setError('请先粘贴日志或导入 TXT / CSV 文件'); return; }
    const csvDataColumn = column(dataColumn);
    if (mode === 'csv' && csvDataColumn === undefined) { setError('CSV 数据列必须是大于 0 的列号'); return; }
    activeParse.current?.abort(); const controller = new AbortController(); activeParse.current = controller;
    setBusy(true); setError(''); setResult(null); setExecution(null); setPage(0); setSelectedIds(new Set());
    const common: PlainTextLogConfig = { name: sourceName, origin: sourceName === '粘贴文本' ? 'paste' : 'file', encoding, dataMode };
    try {
      const parsed = mode === 'csv'
        ? await parseCommunicationLogInBackground({ mode, source, config: { ...common, delimiter, hasHeader, dataColumn: csvDataColumn!, timestampColumn: column(timestampColumn), directionColumn: column(directionColumn), channelColumn: column(channelColumn) } satisfies CsvLogConfig }, { signal: controller.signal })
        : await parseCommunicationLogInBackground({ mode, source, config: common }, { signal: controller.signal });
      setResult(parsed.result); setExecution(parsed.execution);
    } catch (reason) { setError(reason instanceof DOMException && reason.name === 'AbortError' ? '解析已取消，可调整配置后重新执行' : reason instanceof Error ? reason.message : String(reason)); }
    finally { if (activeParse.current === controller) { activeParse.current = null; setBusy(false); } }
  };
  const exportResult = (format: 'csv' | 'markdown' | 'continuous-hex' | 'line-hex') => {
    if (!result) return;
    try {
      const exportSource = communicationLogSubset(result, filteredRecords);
      const content = format === 'csv' ? communicationLogToCsv(exportSource) : format === 'markdown' ? communicationLogToMarkdown(exportSource) : communicationLogToHex(exportSource, format === 'continuous-hex' ? 'continuous' : 'per-line');
      const extension = format === 'csv' ? 'csv' : format === 'markdown' ? 'md' : 'hex.txt';
      const mime = format === 'csv' ? 'text/csv;charset=utf-8' : format === 'markdown' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8';
      downloadBrowserText(content, `communication-log-${result.source.id}.${extension}`, mime); setError('');
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };
  const config = (): CommunicationLogPresetConfig => ({ schemaVersion: 1, mode, encoding, dataMode, delimiter, hasHeader, dataColumn, timestampColumn, directionColumn, channelColumn });
  const applyPreset = (value: CommunicationLogPresetConfig) => { setMode(value.mode); setEncoding(value.encoding); setDataMode(value.dataMode); setDelimiter(value.delimiter); setHasHeader(value.hasHeader); setDataColumn(value.dataColumn); setTimestampColumn(value.timestampColumn); setDirectionColumn(value.directionColumn); setChannelColumn(value.channelColumn); setResult(null); };
  const savePreset = () => {
    try { const saved = saveToolPreset('communication-log', presetName, config(), normalizeCommunicationLogPreset); setPresets(listToolPresets('communication-log', normalizeCommunicationLogPreset)); setSelectedPresetId(saved.id); setPresetName(''); setError(''); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };
  const removePreset = () => { if (!selectedPresetId) return; deleteToolPreset('communication-log', selectedPresetId); setPresets(listToolPresets('communication-log', normalizeCommunicationLogPreset)); setSelectedPresetId(''); };
  const toggleRecord = (id: string) => setSelectedIds(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const sendToFrameTool = () => {
    if (!result) return;
    try {
      const records = result.records.filter(record => selectedIds.has(record.id));
      writeCommunicationLogHandoff(createCommunicationLogHandoff({ sourceId: result.source.id, sourceName: result.source.name, records }));
      globalThis.location.hash = '/toolbox/frame';
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };
  return <div className="space-y-3">
    <section className="rounded-xl border border-[#30363d] bg-[#111820] p-4">
      <div className="flex flex-wrap gap-2 text-xs">{(['plain-text', 'csv'] as const).map(item => <button key={item} type="button" onClick={() => setMode(item)} className={`rounded px-3 py-1.5 ${mode === item ? 'bg-blue-500/20 text-blue-300' : 'bg-[#0d1117] text-gray-500'}`}>{item === 'plain-text' ? '普通文本' : 'CSV'}</button>)}<select aria-label="文件编码" value={encoding} onChange={event => setEncoding(event.target.value as Encoding)} className="field ml-auto max-w-36"><option value="utf-8">UTF-8</option><option value="gb18030">GB18030 / GBK</option></select></div>
      <label className="mt-3 block text-[11px] text-gray-500">通信日志原文<textarea aria-label="通信日志原文" value={source} onChange={event => updateSource(event.target.value, '粘贴文本')} rows={8} className="field mt-1 resize-y font-mono" placeholder={'例如：[12:00:01] [RX] 01 03\n[12:00:02] [TX] 01 03 02 12 34'} /></label>
      <div className="mt-2 flex flex-wrap items-center gap-2"><label className="inline-flex cursor-pointer items-center gap-2 rounded border border-[#30363d] px-3 py-2 text-xs text-gray-400"><FileUp size={13} />导入 TXT / CSV<input aria-label="导入通信日志" type="file" accept=".txt,.log,.csv,text/plain,text/csv" className="hidden" disabled={busy} onChange={event => { void importFile(event.target.files?.[0]); event.target.value = ''; }} /></label>{pendingCapture && <button type="button" onClick={importCapture} className="rounded border border-green-500/30 px-3 py-2 text-xs text-green-300">导入待处理通信捕获（{pendingCapture.records.length} 条）</button>}<span className="min-w-0 flex-1 truncate text-[11px] text-gray-600">{sourceName} · 最多 16 MiB / 200,000 条；内容仅在本地处理</span></div>
    </section>
    <section className="rounded-xl border border-[#30363d] bg-[#111820] p-4">
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4"><label className="text-[11px] text-gray-500">数据解释<select aria-label="数据解释" value={dataMode} onChange={event => setDataMode(event.target.value as typeof dataMode)} className="field mt-1"><option value="auto">自动识别 HEX / 文本</option><option value="hex">严格 HEX</option><option value="text">文本</option></select></label>{mode === 'csv' && <><label className="text-[11px] text-gray-500">分隔符<select aria-label="CSV 分隔符" value={delimiter} onChange={event => setDelimiter(event.target.value as typeof delimiter)} className="field mt-1"><option value=",">逗号</option><option value=";">分号</option><option value={'\t'}>Tab</option></select></label><label className="text-[11px] text-gray-500">数据列（从 1 开始）<input aria-label="CSV 数据列" value={dataColumn} onChange={event => setDataColumn(event.target.value)} className="field mt-1" /></label><label className="flex items-end gap-2 pb-2 text-[11px] text-gray-500"><input type="checkbox" checked={hasHeader} onChange={event => setHasHeader(event.target.checked)} />首行为表头</label><label className="text-[11px] text-gray-500">时间列（可空）<input aria-label="CSV 时间列" value={timestampColumn} onChange={event => setTimestampColumn(event.target.value)} className="field mt-1" /></label><label className="text-[11px] text-gray-500">方向列（可空）<input aria-label="CSV 方向列" value={directionColumn} onChange={event => setDirectionColumn(event.target.value)} className="field mt-1" /></label><label className="text-[11px] text-gray-500">通道列（可空）<input aria-label="CSV 通道列" value={channelColumn} onChange={event => setChannelColumn(event.target.value)} className="field mt-1" /></label></>}</div>
      <div className="mt-3 flex flex-wrap items-end gap-2 rounded border border-[#30363d] bg-[#0d1117] p-2"><label className="min-w-40 flex-1 text-[10px] text-gray-600">配置名称<input aria-label="配置名称" value={presetName} onChange={event => setPresetName(event.target.value)} className="field mt-1" placeholder="例如：设备串口 CSV" /></label><button type="button" onClick={savePreset} disabled={!presetName.trim()} className="inline-flex items-center gap-1 rounded border border-blue-500/30 px-2 py-2 text-[11px] text-blue-300 disabled:opacity-30"><Save size={11} />只保存配置</button><select aria-label="已保存配置" value={selectedPresetId} onChange={event => { const selected = presets.find(item => item.id === event.target.value); setSelectedPresetId(event.target.value); if (selected) applyPreset(selected.value); }} className="field max-w-52"><option value="">选择已保存配置</option>{presets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select><button type="button" aria-label="删除已保存配置" onClick={removePreset} disabled={!selectedPresetId} className="rounded border border-[#30363d] p-2 text-gray-500 disabled:opacity-30"><Trash2 size={12} /></button><span className="w-full text-[10px] text-gray-700">不会保存日志正文或解析结果</span></div>
      {candidates.length > 0 && <div className="mt-3 rounded border border-yellow-500/20 bg-yellow-500/5 p-3 text-[11px] text-yellow-200"><b>候选格式（仅提示，不自动切换）</b>{candidates.map(candidate => <p key={candidate.adapterId} className="mt-1 text-gray-400">{candidate.adapterId} · 置信度 {(candidate.confidence * 100).toFixed(0)}% · {candidate.evidence.join('；')}</p>)}</div>}
      <div className="mt-3 flex gap-2"><button type="button" onClick={() => void parse()} disabled={busy || !source.trim()} className="inline-flex items-center gap-1 rounded bg-blue-600 px-3 py-2 text-xs text-white disabled:opacity-40"><Play size={12} />解析日志</button>{busy && <button type="button" onClick={() => activeParse.current?.abort()} className="inline-flex items-center gap-1 rounded border border-red-500/30 px-3 py-2 text-xs text-red-300"><Square size={11} />取消</button>}{busy && <span role="status" className="self-center text-xs text-blue-300">本地后台处理中…</span>}</div>
      {error && <p role="alert" className="mt-3 rounded border border-red-500/20 bg-red-500/5 p-2 text-xs text-red-300">{error}</p>}
    </section>
    {result && <section className="rounded-xl border border-[#30363d] bg-[#111820] p-4">
      <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">{[['总行数', result.summary.totalLines], ['有效 / 无效', `${result.summary.validRecords} / ${result.summary.invalidRecords}`], ['RX', result.summary.rxRecords], ['TX', result.summary.txRecords], ['方向未知', result.summary.unknownDirectionRecords], ['提取字节', formatBytes(result.summary.extractedBytes)]].map(([label, value]) => <div key={label} className="rounded bg-[#0d1117] px-3 py-2"><span className="block text-[10px] text-gray-600">{label}</span><code className="text-xs text-gray-200">{value}</code></div>)}</div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-6"><label className="text-[10px] text-gray-600 lg:col-span-2">内容筛选<input aria-label="日志内容筛选" value={filterQuery} onChange={event => setFilterQuery(event.target.value)} className="field mt-1" placeholder="HEX、文本、通道、时间或原文" /></label><label className="text-[10px] text-gray-600">方向<select aria-label="筛选方向" value={filterDirection} onChange={event => setFilterDirection(event.target.value as typeof filterDirection)} className="field mt-1"><option value="all">全部</option><option value="rx">RX</option><option value="tx">TX</option><option value="unknown">未知</option></select></label><label className="text-[10px] text-gray-600">状态<select aria-label="筛选状态" value={filterStatus} onChange={event => setFilterStatus(event.target.value as typeof filterStatus)} className="field mt-1"><option value="all">全部</option><option value="valid">有效</option><option value="warning">警告</option><option value="invalid">无效</option></select></label><label className="text-[10px] text-gray-600">数据类型<select aria-label="筛选数据类型" value={filterData} onChange={event => setFilterData(event.target.value as typeof filterData)} className="field mt-1"><option value="all">全部</option><option value="hex">HEX</option><option value="text">文本</option></select></label><div className="grid grid-cols-2 gap-1"><label className="text-[10px] text-gray-600">起始行<input aria-label="筛选起始行" value={lineFrom} onChange={event => setLineFrom(event.target.value)} className="field mt-1" /></label><label className="text-[10px] text-gray-600">结束行<input aria-label="筛选结束行" value={lineTo} onChange={event => setLineTo(event.target.value)} className="field mt-1" /></label></div></div>
      <div className="mt-2 flex flex-wrap items-center gap-2"><p className="mr-auto text-[10px] text-blue-300">当前匹配 {filteredRecords.length} / {result.records.length} 条；导出仅包含当前筛选结果</p><button type="button" onClick={() => setSelectedIds(current => { const next = new Set(current); visibleRecords.forEach(record => next.add(record.id)); return next; })} disabled={!visibleRecords.length} className="rounded border border-[#30363d] px-2 py-1 text-[10px] text-gray-400 disabled:opacity-30">选择本页</button><button type="button" onClick={() => setSelectedIds(new Set())} disabled={!selectedIds.size} className="rounded border border-[#30363d] px-2 py-1 text-[10px] text-gray-400 disabled:opacity-30">清除选择</button><button type="button" onClick={sendToFrameTool} disabled={!selectedIds.size} className="rounded border border-purple-500/30 px-2 py-1 text-[10px] text-purple-300 disabled:opacity-30">发送选中项到协议帧（{selectedIds.size}）</button></div>
      <div className="mt-2 flex flex-wrap items-center gap-2"><p className="mr-auto text-[10px] text-gray-600">{execution === 'worker' ? 'Web Worker 已完成' : execution === 'main-thread-fallback' ? '浏览器兼容模式已完成' : '通信捕获适配器已完成'} · 适配器 {result.adapterId} v{result.adapterVersion} · 原始行证据保留</p>{([['csv', 'CSV'], ['markdown', 'Markdown 报告'], ['continuous-hex', '连续 HEX'], ['line-hex', '逐行 HEX']] as const).map(([format, label]) => <button key={format} type="button" onClick={() => exportResult(format)} className="inline-flex items-center gap-1 rounded border border-[#30363d] px-2 py-1 text-[10px] text-gray-400"><Download size={10} />{label}</button>)}</div>
      <div className="mt-3 max-h-[28rem] overflow-auto rounded border border-[#30363d] scrollbar-thin"><table className="w-full min-w-[800px] text-left text-[11px]"><thead className="sticky top-0 bg-[#0d1117] text-gray-500"><tr><th className="px-3 py-2">选择</th><th>原始行</th><th>方向</th><th>时间</th><th>数据</th><th>状态 / 诊断</th><th>原文证据</th></tr></thead><tbody>{visibleRecords.map(record => <tr key={record.id} className="border-t border-[#30363d]/60 align-top"><td className="px-3 py-2"><input aria-label={`选择来源行 ${record.sourceLine}`} type="checkbox" checked={selectedIds.has(record.id)} onChange={() => toggleRecord(record.id)} /></td><td className="py-2 font-mono">{record.sourceLine}</td><td className="uppercase">{record.direction}</td><td>{record.timestamp ?? '—'}</td><td className="max-w-64 break-all font-mono text-blue-300">{record.hex ?? record.text ?? '—'}</td><td className={record.status === 'invalid' ? 'text-red-300' : 'text-green-300'}>{record.status}{record.diagnostics.length ? ` · ${record.diagnostics.map(item => item.message).join('；')}` : ''}</td><td className="max-w-96 break-all font-mono text-gray-500">{record.rawText}</td></tr>)}</tbody></table></div>
      <div className="mt-2 flex items-center justify-end gap-2 text-[11px] text-gray-500"><span>第 {displayPage + 1} / {pageCount} 页，每页最多 {PAGE_SIZE} 条</span><button disabled={displayPage === 0} onClick={() => setPage(Math.max(0, displayPage - 1))} className="rounded border border-[#30363d] px-2 py-1 disabled:opacity-30">上一页</button><button disabled={displayPage + 1 >= pageCount} onClick={() => setPage(Math.min(pageCount - 1, displayPage + 1))} className="rounded border border-[#30363d] px-2 py-1 disabled:opacity-30">下一页</button></div>
    </section>}
  </div>;
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileSearch, Search } from 'lucide-react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { analyzeSelectedElf, compareElfAnalysisSymbols, lookupElfAddress, type ElfAddressLookup, type ElfAnalysis, type ElfSymbolComparison } from '../../services/elfAgent';
import { revokeLocalPath, selectLocalFile } from '../../services/localFiles';
import { parseBuildArtifactRouteState, routeStateContext, saveBuildAnalysisRecord, type BuildAnalysisContext } from '../../services/buildAnalysisRecords';
import BuildAnalysisAssociation from '../../features/project/BuildAnalysisAssociation';
import { downloadBrowserText } from '../../services/browserDownload';
import { elfBatchCsv, parseElfAddressBatch, resolveElfAddressBatch, type ElfBatchDiagnostic, type ElfBatchResolution } from './elfBatch';
import { compareElfAnalyses, elfSectionComparisonCsv, elfSymbolComparisonCsv } from './elfCompare';

const size = (value: number) => value >= 1024 * 1024 ? `${(value / 1024 / 1024).toFixed(2)} MiB` : value >= 1024 ? `${(value / 1024).toFixed(2)} KiB` : `${value} B`;
function Value({ label, value }: { label: string; value: string | number }) { return <div className="rounded-lg bg-[#0d1117] px-3 py-2"><span className="block text-[10px] text-gray-600">{label}</span><code className="mt-1 block break-all text-xs text-gray-200">{value}</code></div>; }

export default function ElfTool() {
  const [searchParams] = useSearchParams();
  const location = useLocation(), navigate = useNavigate(), consumedIncoming = useRef(false);
  const [analysis, setAnalysis] = useState<ElfAnalysis | null>(null);
  const [baseline, setBaseline] = useState<ElfAnalysis | null>(null), [baselineName, setBaselineName] = useState(''), [baselineBusy, setBaselineBusy] = useState(false), [baselineError, setBaselineError] = useState('');
  const [symbolComparison, setSymbolComparison] = useState<ElfSymbolComparison | null>(null), [symbolComparisonError, setSymbolComparisonError] = useState('');
  const [fileName, setFileName] = useState('');
  const [address, setAddress] = useState(() => searchParams.get('address') || '');
  const [lookup, setLookup] = useState<ElfAddressLookup | null>(null);
  const [busy, setBusy] = useState(false);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [error, setError] = useState('');
  const [lookupError, setLookupError] = useState('');
  const [batchSource, setBatchSource] = useState(''), [batchResults, setBatchResults] = useState<ElfBatchResolution[]>([]), [batchDiagnostics, setBatchDiagnostics] = useState<ElfBatchDiagnostic[]>([]), [batchError, setBatchError] = useState(''), [batchProgress, setBatchProgress] = useState(''), [batchBusy, setBatchBusy] = useState(false);
  const batchAbort = useRef<AbortController | null>(null);
  const [associationContext, setAssociationContext] = useState<BuildAnalysisContext | null>(null), [associationRevision, setAssociationRevision] = useState(0);
  const comparison = useMemo(() => baseline && analysis ? compareElfAnalyses(baseline, analysis) : null, [analysis, baseline]);
  const symbolComparisonBusy = Boolean(analysis && baseline && !symbolComparison && !symbolComparisonError);

  useEffect(() => {
    if (!analysis || !baseline) return;
    let active = true;
    void compareElfAnalysisSymbols(analysis.analysisId, baseline.analysisId).then(result => { if (active) setSymbolComparison(result); }).catch(reason => { if (active) setSymbolComparisonError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { active = false; };
  }, [analysis, baseline]);

  const consumeSelection = useCallback(async (selectionId: string, name: string, context: BuildAnalysisContext | null = null) => {
    setAssociationContext(context);
    setBusy(true); setError(''); setLookup(null); setLookupError(''); setSymbolComparison(null); setSymbolComparisonError('');
    try {
      setFileName(name || 'ELF');
      try { const result = await analyzeSelectedElf(selectionId); setAnalysis(result); setAddress(current => current || result.entry); if (context) { saveBuildAnalysisRecord(context, 'elf', { summary: { machine: result.machine, bits: result.bits, entry: result.entry, symbols: result.symbolCount, namedSymbols: result.namedSymbolCount, hasDwarf: result.hasDwarf, hasSourceLines: result.hasSourceLines, sourceLines: result.dwarfLineCount, warnings: result.warnings.length } }); setAssociationRevision(value => value + 1); } }
      finally { await revokeLocalPath(selectionId).catch(() => undefined); }
    } catch (reason) { const message = reason instanceof Error ? reason.message : String(reason); setAnalysis(null); setError(message); if (context) { saveBuildAnalysisRecord(context, 'elf', { error: message }); setAssociationRevision(value => value + 1); } }
    finally { setBusy(false); }
  }, []);
  const select = async () => { setBusy(true); setError(''); try { const selected = await selectLocalFile(); if (!selected.cancelled && selected.selectionId) await consumeSelection(selected.selectionId, selected.name || 'ELF'); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } finally { setBusy(false); } };
  const selectBaseline = async () => { setBaselineBusy(true); setBaselineError(''); try { const selected = await selectLocalFile(); if (selected.cancelled || !selected.selectionId) return; let nextBaseline: ElfAnalysis; try { nextBaseline = await analyzeSelectedElf(selected.selectionId); } finally { await revokeLocalPath(selected.selectionId).catch(() => undefined); } setSymbolComparison(null); setSymbolComparisonError(''); setBaseline(nextBaseline); setBaselineName(selected.name || 'ELF 基线'); } catch (reason) { setBaselineError(reason instanceof Error ? reason.message : String(reason)); } finally { setBaselineBusy(false); } };
  useEffect(() => {
    const incoming = parseBuildArtifactRouteState(location.state);
    if (consumedIncoming.current || !incoming) return;
    consumedIncoming.current = true; void consumeSelection(incoming.selectionId, incoming.fileName || 'ELF', routeStateContext(incoming));
    void navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [consumeSelection, location.pathname, location.search, location.state, navigate]);
  const locate = async () => {
    if (!analysis || !address.trim()) return;
    setLookupBusy(true); setLookupError('');
    try { setLookup(await lookupElfAddress(analysis.analysisId, address)); }
    catch (reason) { setLookup(null); setLookupError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setLookupBusy(false); }
  };
  const locateBatch = async () => {
    if (!analysis || !batchSource.trim()) return;
    setBatchError(''); setBatchResults([]); setBatchProgress('正在解析地址清单…'); setBatchBusy(true);
    try {
      const parsed = parseElfAddressBatch(batchSource); setBatchDiagnostics(parsed.diagnostics);
      const controller = new AbortController(); batchAbort.current = controller;
      if (parsed.truncated) setBatchError('地址超过 200 项，仅处理前 200 项');
      const results = await resolveElfAddressBatch(parsed.entries, value => lookupElfAddress(analysis.analysisId, value), { signal: controller.signal, concurrency: 4, onProgress: (completed, total) => setBatchProgress(`正在定位 ${completed}/${total}`) });
      setBatchResults(results); setBatchProgress(`完成：${results.filter(item => item.status === 'resolved').length} 成功，${results.filter(item => item.status !== 'resolved').length} 未解析或失败`);
    } catch (reason) { setBatchError(reason instanceof DOMException && reason.name === 'AbortError' ? '批量地址定位已取消；已完成结果未导出' : reason instanceof Error ? reason.message : String(reason)); setBatchProgress(''); }
    finally { batchAbort.current = null; setBatchBusy(false); }
  };
  const download = () => {
    if (!analysis) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify({ fileName, analyzedAt: new Date().toISOString(), ...analysis }, null, 2)], { type: 'application/json' }));
    link.download = `${fileName || 'elf'}-analysis.json`; link.click(); URL.revokeObjectURL(link.href);
  };

  return <>
    <BuildAnalysisAssociation context={associationContext} revision={associationRevision} />
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <button onClick={() => void select()} disabled={busy} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-xs text-white disabled:opacity-40"><FileSearch size={14} />{busy ? '正在分析…' : '选择 ELF / AXF / OUT'}</button>
      <button onClick={() => void selectBaseline()} disabled={baselineBusy} className="inline-flex items-center gap-1 rounded border border-[#30363d] px-3 py-2 text-xs text-gray-300 disabled:opacity-40"><FileSearch size={13} />{baselineBusy ? '分析基线…' : '选择比较基线'}</button>
      <span className="min-w-0 flex-1 truncate text-xs text-gray-500">{fileName || '通过 Local Agent 系统选择器读取，不要求重新编译'}</span>
      <button onClick={download} disabled={!analysis} className="inline-flex items-center gap-1 rounded border border-[#30363d] px-3 py-2 text-xs text-gray-400 disabled:opacity-30"><Download size={13} />导出 JSON</button>
    </div>
    {(error || baselineError) && <div className="mb-3 rounded border border-red-500/20 bg-red-500/5 p-3 text-xs text-red-300">{error || baselineError}</div>}
    {analysis && <>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <Value label="格式" value={`${analysis.bits}-bit ${analysis.byteOrder}-endian`} /><Value label="目标架构" value={`${analysis.machine} (${analysis.machineId})`} />
        <Value label="文件类型 / 入口" value={`${analysis.type} / ${analysis.entry}`} /><Value label="文件大小" value={size(analysis.fileSize)} />
        <Value label="程序段 / 节区" value={`${analysis.segments.length} / ${analysis.sections.length}`} /><Value label="符号" value={analysis.hasSymbols ? `${analysis.namedSymbolCount} 个命名 / ${analysis.symbolCount} 个总计` : '未发现'} />
        <Value label="DWARF" value={analysis.hasDwarf ? `${analysis.dwarfSections.join(', ')}${analysis.dwarfVersions.length ? ` / v${analysis.dwarfVersions.join(', v')}` : ''}` : '未发现'} /><Value label="源码定位能力" value={analysis.hasSourceLines ? `${analysis.dwarfLineCount} 条源码行` : analysis.hasSymbols ? '函数/对象级' : '仅地址/节区级'} />
      </div>
      {analysis.warnings.length > 0 && <div className="mt-3 rounded border border-yellow-500/20 bg-yellow-500/5 p-3 text-xs text-yellow-300">{analysis.warnings.join('；')}</div>}

      {comparison && <section className="mt-3 rounded border border-[#30363d] bg-[#0d1117] p-3"><div className="flex flex-wrap items-center gap-2"><div className="min-w-0 flex-1"><h3 className="text-xs font-semibold text-blue-300">ELF 节区版本比较</h3><p className="mt-1 truncate text-[10px] text-gray-600">基线：{baselineName} · 当前：{fileName}</p></div><button onClick={() => downloadBrowserText(`\uFEFF${elfSectionComparisonCsv(comparison)}`, `elf-sections-${Date.now()}.csv`, 'text/csv;charset=utf-8')} disabled={!comparison.compatible} className="flex items-center gap-1 rounded border border-[#30363d] px-2 py-1 text-xs disabled:opacity-30"><Download size={12} />导出比较 CSV</button></div>{!comparison.compatible ? <p role="alert" className="mt-2 text-xs text-yellow-300">不可比较：{comparison.incompatibilities.join('；')}</p> : <><div className="mt-2 flex flex-wrap gap-3 text-[10px] text-gray-400"><span>节区合计 {size(comparison.summary.baselineBytes)} → {size(comparison.summary.currentBytes)}</span><span className={comparison.summary.deltaBytes > 0 ? 'text-red-300' : 'text-green-300'}>Δ {comparison.summary.deltaBytes >= 0 ? '+' : ''}{size(Math.abs(comparison.summary.deltaBytes))}</span><span>新增 {comparison.summary.added} · 删除 {comparison.summary.removed} · 变化 {comparison.summary.changed}</span></div><div className="mt-2 max-h-56 overflow-auto"><table className="w-full min-w-[620px] text-left text-[10px]"><thead className="text-gray-600"><tr><th>节区</th><th>状态</th><th>基线</th><th>当前</th><th>增量</th><th>类型/标志</th></tr></thead><tbody>{comparison.rows.filter(item => item.status !== 'unchanged').map(item => <tr key={item.name} className="border-t border-[#30363d]"><td className="font-mono">{item.name}</td><td>{item.status}</td><td>{item.baselineSize === null ? '—' : size(item.baselineSize)}</td><td>{item.currentSize === null ? '—' : size(item.currentSize)}</td><td>{item.delta === null ? '—' : `${item.delta >= 0 ? '+' : ''}${item.delta} B`}</td><td>{item.baselineType ?? '—'}/{item.baselineFlags ?? '—'} → {item.currentType ?? '—'}/{item.currentFlags ?? '—'}</td></tr>)}</tbody></table></div><p className="mt-2 text-[9px] text-gray-600">{comparison.boundary}</p></>}</section>}

      {baseline && <section className="mt-3 rounded border border-[#30363d] bg-[#0d1117] p-3"><div className="flex flex-wrap items-center gap-2"><div className="min-w-0 flex-1"><h3 className="text-xs font-semibold text-purple-300">完整符号表版本比较</h3><p className="mt-1 text-[10px] text-gray-600">由 Local Agent 对两份有界完整符号表计算，不使用页面符号预览。</p></div><button onClick={() => symbolComparison && downloadBrowserText(`\uFEFF${elfSymbolComparisonCsv(symbolComparison)}`, `elf-symbols-${Date.now()}.csv`, 'text/csv;charset=utf-8')} disabled={!symbolComparison?.compatible || !symbolComparison.rowsComplete} className="flex items-center gap-1 rounded border border-[#30363d] px-2 py-1 text-xs disabled:opacity-30"><Download size={12} />导出符号 CSV</button></div>{symbolComparisonBusy && <p role="status" className="mt-2 text-xs text-blue-300">正在比较完整符号表…</p>}{symbolComparisonError && <p role="alert" className="mt-2 text-xs text-red-300">符号比较失败：{symbolComparisonError}</p>}{symbolComparison && (!symbolComparison.compatible ? <p role="alert" className="mt-2 text-xs text-yellow-300">不可比较：{symbolComparison.incompatibilities.join('；')}</p> : <><div className="mt-2 flex flex-wrap gap-3 text-[10px] text-gray-400"><span>可比较符号 {symbolComparison.summary!.baselineComparable} → {symbolComparison.summary!.currentComparable}</span><span>匹配 {symbolComparison.summary!.compared}</span><span>新增 {symbolComparison.summary!.added} · 删除 {symbolComparison.summary!.removed} · 变化 {symbolComparison.summary!.changed}</span><span>歧义 {symbolComparison.ambiguous.baselineCount ?? symbolComparison.ambiguous.baseline.length} / {symbolComparison.ambiguous.currentCount ?? symbolComparison.ambiguous.current.length}</span></div><div className="mt-2 max-h-64 overflow-auto"><table className="w-full min-w-[720px] text-left text-[10px]"><thead className="text-gray-600"><tr><th>符号</th><th>类型/绑定</th><th>节区</th><th>状态</th><th>基线</th><th>当前</th><th>增量</th></tr></thead><tbody>{symbolComparison.rows.map((item, index) => <tr key={`${item.name}-${item.type}-${item.binding}-${item.sectionName}-${index}`} className="border-t border-[#30363d]"><td className="font-mono text-green-300">{item.name}</td><td>{item.type}/{item.binding}</td><td>{item.sectionName}</td><td>{item.status}</td><td>{item.baselineSize === null ? '—' : size(item.baselineSize)}</td><td>{item.currentSize === null ? '—' : size(item.currentSize)}</td><td>{item.delta === null ? '—' : `${item.delta >= 0 ? '+' : ''}${item.delta} B`}</td></tr>)}</tbody></table></div><p className={`mt-2 text-[9px] ${symbolComparison.rowsComplete ? 'text-gray-600' : 'text-yellow-300'}`}>{symbolComparison.boundary}</p></>)}</section>}

      <section className="mt-3 rounded border border-[#30363d] bg-[#0d1117] p-3">
        <div className="mb-2 flex flex-wrap items-end gap-2">
          <label className="min-w-[220px] flex-1 text-[10px] text-gray-500">PC / LR / 任意地址
            <input value={address} onChange={event => setAddress(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void locate(); }} placeholder="例如 0x08000108" className="mt-1 w-full rounded border border-[#30363d] bg-[#080b0f] px-3 py-2 font-mono text-xs text-gray-200 outline-none focus:border-blue-500" />
          </label>
          <button onClick={() => void locate()} disabled={lookupBusy || !address.trim()} className="inline-flex items-center gap-1 rounded bg-blue-600 px-3 py-2 text-xs text-white disabled:opacity-40"><Search size={13} />{lookupBusy ? '定位中…' : '定位地址'}</button>
        </div>
        {lookupError && <div className="text-xs text-red-300">{lookupError}</div>}
        {lookup && <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <Value label="匹配级别 / 可信度" value={`${lookup.match} / ${lookup.confidence}`} />
          <Value label="规范化地址" value={`${lookup.normalizedAddress}${lookup.thumbBitCleared ? '（已清除 Thumb 位）' : ''}`} />
          <Value label="符号 / 偏移" value={lookup.symbol ? `${lookup.symbol.name} + ${lookup.symbol.offset}` : '未匹配符号'} />
          <Value label="节区 / 偏移" value={lookup.section ? `${lookup.section.name} + ${lookup.section.offset}` : '未匹配节区'} />
          <Value label="源码位置" value={lookup.source ? `${lookup.source.file}:${lookup.source.line}${lookup.source.column ? `:${lookup.source.column}` : ''}` : '没有匹配的受支持行表'} />
          <p className="sm:col-span-2 lg:col-span-3 text-[11px] text-gray-500">{lookup.note}</p>
        </div>}
      </section>

      <section className="mt-3 rounded border border-[#30363d] bg-[#0d1117] p-3">
        <div className="flex flex-wrap items-start gap-2"><label className="min-w-[280px] flex-1 text-[10px] text-gray-500">批量 PC / LR / 地址清单<textarea aria-label="ELF 批量地址清单" value={batchSource} onChange={event => setBatchSource(event.target.value)} rows={5} className="field mt-1 resize-y font-mono" placeholder={'每行一个地址，或粘贴 HardFault 异常帧 CSV；最多 64 KiB / 200 个地址\nPC 0x08000101\nLR 0x08000201'} /></label><div className="flex gap-2 pt-5"><button onClick={() => void locateBatch()} disabled={!batchSource.trim() || batchBusy} className="rounded bg-blue-600 px-3 py-2 text-xs text-white disabled:opacity-40">批量定位</button>{batchBusy && <button onClick={() => batchAbort.current?.abort()} className="rounded border border-red-500/30 px-3 py-2 text-xs text-red-300">取消</button>}<button onClick={() => downloadBrowserText(`\uFEFF${elfBatchCsv(batchResults)}`, `elf-addresses-${Date.now()}.csv`, 'text/csv;charset=utf-8')} disabled={!batchResults.length} className="rounded border border-[#30363d] px-3 py-2 text-xs text-gray-400 disabled:opacity-30">导出 CSV</button></div></div>
        {batchProgress && <p role="status" className="mt-2 text-[10px] text-blue-300">{batchProgress}</p>}{batchError && <p role="alert" className="mt-2 text-[10px] text-yellow-300">{batchError}</p>}{batchDiagnostics.length > 0 && <div className="mt-2 max-h-24 overflow-auto rounded border border-yellow-500/20 p-2 text-[10px] text-yellow-300">{batchDiagnostics.slice(0, 50).map(item => <p key={`${item.sourceLine}-${item.text}`}>行 {item.sourceLine}：{item.message} · {item.text}</p>)}</div>}
        {batchResults.length > 0 && <div className="mt-3 max-h-72 overflow-auto rounded border border-[#30363d]"><table className="w-full min-w-[760px] text-left text-[10px]"><thead className="sticky top-0 bg-[#111820] text-gray-600"><tr><th className="p-2">来源行 / 角色</th><th>请求 / 规范化地址</th><th>状态</th><th>符号 / 节区</th><th>源码 / 错误</th></tr></thead><tbody>{batchResults.map(item => <tr key={`${item.index}-${item.address}`} className="border-t border-[#30363d]"><td className="p-2">{item.sourceLine} · {item.role}</td><td className="font-mono">{item.address}{item.lookup ? ` → ${item.lookup.normalizedAddress}` : ''}</td><td className={item.status === 'resolved' ? 'text-green-300' : item.status === 'error' ? 'text-red-300' : 'text-yellow-300'}>{item.status}</td><td>{item.lookup?.symbol ? `${item.lookup.symbol.name} + ${item.lookup.symbol.offset}` : item.lookup?.section?.name ?? '—'}</td><td>{item.error || (item.lookup?.source ? `${item.lookup.source.file}:${item.lookup.source.line}:${item.lookup.source.column}` : item.lookup?.note ?? '—')}</td></tr>)}</tbody></table></div>}
      </section>

      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <section className="overflow-hidden rounded border border-[#30363d]"><h3 className="bg-[#111820] px-3 py-2 text-xs font-semibold">程序段</h3><div className="max-h-64 overflow-auto"><table className="w-full text-left text-[10px]"><thead className="text-gray-600"><tr><th className="p-2">类型</th><th>虚拟地址</th><th>文件 / 内存</th></tr></thead><tbody>{analysis.segments.map(item => <tr key={item.index} className="border-t border-[#20262d]"><td className="p-2 text-blue-300">{item.type}</td><td className="font-mono">{item.virtualAddress}</td><td>{size(item.fileSize)} / {size(item.memorySize)}</td></tr>)}</tbody></table></div></section>
        <section className="overflow-hidden rounded border border-[#30363d]"><h3 className="bg-[#111820] px-3 py-2 text-xs font-semibold">节区</h3><div className="max-h-64 overflow-auto"><table className="w-full text-left text-[10px]"><thead className="text-gray-600"><tr><th className="p-2">名称</th><th>类型</th><th>地址</th><th>大小</th></tr></thead><tbody>{analysis.sections.filter(item => item.name).map(item => <tr key={item.index} className="border-t border-[#20262d]"><td className="p-2 font-mono text-green-300">{item.name}</td><td>{item.type}</td><td className="font-mono">{item.address}</td><td>{size(item.size)}</td></tr>)}</tbody></table></div></section>
      </div>
      {analysis.symbolPreview.length > 0 && <section className="mt-3 overflow-hidden rounded border border-[#30363d]"><h3 className="bg-[#111820] px-3 py-2 text-xs font-semibold">符号预览（前 {analysis.symbolPreview.length} 个函数/对象）</h3><div className="max-h-64 overflow-auto"><table className="w-full text-left text-[10px]"><thead className="text-gray-600"><tr><th className="p-2">名称</th><th>类型 / 绑定</th><th>地址</th><th>大小</th><th>节区</th></tr></thead><tbody>{analysis.symbolPreview.map(item => <tr key={`${item.table}-${item.index}`} className="border-t border-[#20262d]"><td className="p-2 font-mono text-green-300">{item.name}</td><td>{item.type} / {item.binding}</td><td className="font-mono">{item.normalizedAddress}</td><td>{size(item.size)}</td><td>{item.sectionName}</td></tr>)}</tbody></table></div></section>}
    </>}
  </>;
}

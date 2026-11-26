import { useMemo, useState } from 'react';
import { downloadBrowserText } from '../../services/browserDownload';
import { formatHex } from '../../utils/embeddedTools';
import { analyzeCanFrame, analyzeCanSchedule, CAN_SCHEDULE_MAX_BYTES, canScheduleAnalysisCsv, parseCanScheduleCsv } from './can';

function Value({ label, value }: { label: string; value: string | number }) {
  return <div className="rounded-lg bg-[#0d1117] px-3 py-2"><span className="block text-[10px] text-gray-600">{label}</span><code className="mt-1 block break-all text-xs text-gray-200">{value}</code></div>;
}

const riskLabels = { low: '低', moderate: '中等', high: '高', critical: '临界', overload: '超载' } as const;

export default function CanTool() {
  const [id, setId] = useState('123');
  const [extended, setExtended] = useState(false);
  const [data, setData] = useState('DE AD BE EF');
  const [bitRate, setBitRate] = useState('500000');
  const [windowMs, setWindowMs] = useState('10');
  const [scheduleName, setScheduleName] = useState('periodic-messages.csv');
  const [schedule, setSchedule] = useState('name,id,format,dlc,period_ms\nControl,100,standard,8,10\nStatus,180,standard,8,100');
  const [fileError, setFileError] = useState('');
  const frameResult = useMemo(() => {
    try { return { value: analyzeCanFrame(id, extended, data, Number(bitRate)), error: '' }; }
    catch (reason) { return { value: null, error: reason instanceof Error ? reason.message : String(reason) }; }
  }, [bitRate, data, extended, id]);
  const scheduleResult = useMemo(() => {
    try {
      const parsed = parseCanScheduleCsv(schedule), analysis = analyzeCanSchedule(parsed.messages, Number(bitRate), Number(windowMs));
      return { parsed, analysis, error: '' };
    } catch (reason) {
      return { parsed: null, analysis: null, error: reason instanceof Error ? reason.message : String(reason) };
    }
  }, [bitRate, schedule, windowMs]);

  const importSchedule = async (file?: File) => {
    if (!file) return;
    if (file.size > CAN_SCHEDULE_MAX_BYTES) { setFileError('报文清单超过 1 MiB 上限'); return; }
    try { setSchedule(await file.text()); setScheduleName(file.name.slice(0, 200)); setFileError(''); }
    catch { setFileError('无法读取报文清单，请确认文件仍可访问'); }
  };
  const exportJson = () => {
    if (!scheduleResult.analysis || !scheduleResult.parsed) return;
    downloadBrowserText(JSON.stringify({ ...scheduleResult.analysis, exportedAt: new Date().toISOString(), source: { name: scheduleName, diagnostics: scheduleResult.parsed.diagnostics, ignoredLines: scheduleResult.parsed.ignoredLines } }, null, 2), `can-load-${Date.now()}.json`, 'application/json;charset=utf-8');
  };

  return <div className="space-y-5">
    <section>
      <h2 className="mb-1 text-sm font-medium text-gray-200">单帧经典 CAN 分析</h2>
      <p className="mb-3 text-[10px] text-gray-600">保留原有标准帧/扩展帧长度与理论最坏位填充估算。</p>
      <div className="mb-3 grid gap-2 sm:grid-cols-2"><label className="text-[11px] text-gray-500">CAN ID（HEX）<input aria-label="单帧 CAN ID" value={id} onChange={event => setId(event.target.value)} className="field mt-1" /></label><label className="text-[11px] text-gray-500">波特率 bit/s<input aria-label="CAN 波特率" type="number" value={bitRate} onChange={event => setBitRate(event.target.value)} className="field mt-1" /></label></div>
      <label className="mb-3 flex items-center gap-2 text-xs text-gray-400"><input type="checkbox" checked={extended} onChange={event => setExtended(event.target.checked)} />29 位扩展帧</label>
      <label className="mb-3 block text-[11px] text-gray-500">数据字节（最多 8 字节）<textarea aria-label="单帧 CAN 数据" value={data} onChange={event => setData(event.target.value)} rows={3} className="field mt-1 resize-none font-mono" /></label>
      {frameResult.error && <p role="alert" className="mb-3 rounded border border-red-500/20 bg-red-500/5 px-3 py-2 text-xs text-red-300">{frameResult.error}</p>}
      {frameResult.value && <div className="grid gap-2 sm:grid-cols-2"><Value label="规范 ID" value={frameResult.value.idHex} /><Value label="DLC" value={frameResult.value.dlc} /><Value label="数据" value={formatHex(frameResult.value.data) || '无'} /><Value label="基础帧长度" value={`${frameResult.value.baseBits} bit`} /><Value label="最坏填充长度" value={`${frameResult.value.worstCaseBits} bit`} /><Value label="理论发送时间" value={`${frameResult.value.durationUs.toFixed(2)}–${frameResult.value.worstDurationUs.toFixed(2)} µs`} /></div>}
    </section>

    <section className="border-t border-[#30363d] pt-4">
      <div className="flex flex-wrap items-start gap-2"><div className="mr-auto"><h2 className="text-sm font-medium text-gray-200">周期报文集合负载</h2><p className="mt-1 text-[10px] text-gray-600">导入真实 CSV，按理论最坏位填充计算平均负载和同步释放窗口上界；坏行单独隔离。</p></div><label className="cursor-pointer rounded border border-[#30363d] px-3 py-2 text-[10px] text-gray-400">导入 CSV<input aria-label="导入 CAN 报文清单" type="file" accept=".csv,text/csv,text/plain" className="hidden" onChange={event => { void importSchedule(event.target.files?.[0]); event.target.value = ''; }} /></label></div>
      <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_12rem]"><label className="text-[10px] text-gray-500">CSV：name,id,format,dlc,period_ms<textarea aria-label="CAN 周期报文清单" value={schedule} onChange={event => { setSchedule(event.target.value); setScheduleName('pasted.csv'); setFileError(''); }} rows={8} className="field mt-1 resize-y font-mono text-[11px]" /></label><div className="space-y-2"><label className="block text-[10px] text-gray-500">突发分析窗口 ms<input aria-label="CAN 突发分析窗口" type="number" min="0.001" max="60000" value={windowMs} onChange={event => setWindowMs(event.target.value)} className="field mt-1" /></label><p className="rounded border border-[#30363d] p-2 text-[10px] leading-5 text-gray-600">format 支持 standard/std/11 与 extended/ext/29。当前仅分析经典 CAN；CAN FD 不会被静默按经典帧计算。</p></div></div>
      {(fileError || scheduleResult.error) && <p role="alert" className="mt-2 rounded border border-red-500/20 bg-red-500/5 px-3 py-2 text-xs text-red-300">{fileError || scheduleResult.error}</p>}
      {scheduleResult.parsed && scheduleResult.parsed.diagnostics.length > 0 && <div className="mt-2 max-h-28 overflow-auto rounded border border-yellow-500/20 bg-yellow-500/5 p-2 text-[10px] text-yellow-200"><b>{scheduleResult.parsed.diagnostics.length} 行未参与计算</b>{scheduleResult.parsed.diagnostics.slice(0, 50).map(item => <p key={`${item.sourceLine}-${item.message}`} className="mt-1">行 {item.sourceLine}：{item.message}</p>)}</div>}
      {scheduleResult.analysis && <div className="mt-3 space-y-3"><div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5"><Value label="有效报文" value={scheduleResult.analysis.messageCount} /><Value label="平均最坏负载" value={`${scheduleResult.analysis.averageLoadPercent.toFixed(2)}%`} /><Value label={`${scheduleResult.analysis.windowMs} ms 同步窗口上界`} value={`${scheduleResult.analysis.synchronizedWindowLoadPercent.toFixed(2)}%`} /><Value label="一次同步突发清空时间" value={`${scheduleResult.analysis.synchronizedBurstDurationUs.toFixed(2)} µs`} /><Value label="平均负载提示" value={riskLabels[scheduleResult.analysis.risk]} /></div><div className="max-h-72 overflow-auto rounded border border-[#30363d]"><table className="w-full min-w-[760px] text-left text-[10px]"><thead className="sticky top-0 bg-[#0d1117] text-gray-500"><tr><th className="px-2 py-2">来源行</th><th>名称</th><th>ID</th><th>DLC</th><th>周期</th><th>最坏位数</th><th>平均负载</th><th>窗口释放/负载</th></tr></thead><tbody>{scheduleResult.analysis.messages.map(item => <tr key={`${item.sourceLine}-${item.name}`} className="border-t border-[#30363d]/60"><td className="px-2 py-1.5">{item.sourceLine}</td><td>{item.name}</td><td className="font-mono">{item.idHex}{item.extended ? ' EXT' : ''}</td><td>{item.dlc}</td><td>{item.periodMs} ms</td><td>{item.worstCaseBits} bit</td><td>{item.averageLoadPercent.toFixed(3)}%</td><td>{item.windowReleases} / {item.windowLoadPercent.toFixed(3)}%</td></tr>)}</tbody></table></div><div className="rounded border border-yellow-500/20 bg-yellow-500/5 p-2 text-[10px] leading-5 text-yellow-200">{scheduleResult.analysis.notes.join(' ')}</div><div className="flex justify-end gap-2"><button type="button" onClick={() => downloadBrowserText(`\uFEFF${canScheduleAnalysisCsv(scheduleResult.analysis!)}`, `can-load-${Date.now()}.csv`, 'text/csv;charset=utf-8')} className="rounded border border-[#30363d] px-3 py-1.5 text-[10px] text-gray-400">导出 CSV</button><button type="button" onClick={exportJson} className="rounded border border-[#30363d] px-3 py-1.5 text-[10px] text-gray-400">导出 JSON 证据</button></div></div>}
    </section>
  </div>;
}

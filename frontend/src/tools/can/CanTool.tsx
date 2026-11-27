import { useMemo, useState } from 'react';
import { downloadBrowserText } from '../../services/browserDownload';
import { formatHex } from '../../utils/embeddedTools';
import { analyzeCanFrame, analyzeCanSchedule, CAN_SCHEDULE_MAX_BYTES, canScheduleAnalysisCsv, parseCanScheduleCsv } from './can';

function Value({ label, value }: { label: string; value: string | number }) {
  return <div className="rounded-lg bg-[#0d1117] px-3 py-2"><span className="block text-[10px] text-gray-600">{label}</span><code className="mt-1 block break-all text-xs text-gray-200">{value}</code></div>;
}
const riskLabels = { low: '低', moderate: '中等', high: '高', critical: '临界', overload: '超载' } as const;
const us = (value: number | null) => value === null ? '未收敛' : `${value.toFixed(2)} µs`;

export default function CanTool() {
  const [id, setId] = useState('123'), [extended, setExtended] = useState(false), [data, setData] = useState('DE AD BE EF');
  const [bitRate, setBitRate] = useState('500000'), [windowMs, setWindowMs] = useState('10');
  const [scheduleName, setScheduleName] = useState('periodic-messages.csv');
  const [schedule, setSchedule] = useState('name,id,format,dlc,period_ms,deadline_ms,jitter_ms\nControl,100,standard,8,10,10,0\nStatus,180,standard,8,100,20,0');
  const [fileError, setFileError] = useState('');
  const frameResult = useMemo(() => {
    try { return { value: analyzeCanFrame(id, extended, data, Number(bitRate)), error: '' }; }
    catch (reason) { return { value: null, error: reason instanceof Error ? reason.message : String(reason) }; }
  }, [bitRate, data, extended, id]);
  const scheduleResult = useMemo(() => {
    try {
      const parsed = parseCanScheduleCsv(schedule), analysis = analyzeCanSchedule(parsed.messages, Number(bitRate), Number(windowMs));
      return { parsed, analysis, error: '' };
    } catch (reason) { return { parsed: null, analysis: null, error: reason instanceof Error ? reason.message : String(reason) }; }
  }, [bitRate, schedule, windowMs]);
  const importSchedule = async (file?: File) => {
    if (!file) return;
    if (file.size > CAN_SCHEDULE_MAX_BYTES) { setFileError('报文清单超过 1 MiB 上限'); return; }
    try { setSchedule(await file.text()); setScheduleName(file.name.slice(0, 200)); setFileError(''); }
    catch { setFileError('无法读取报文清单，请确认文件仍可访问'); }
  };
  const exportJson = () => {
    if (!scheduleResult.analysis || !scheduleResult.parsed) return;
    downloadBrowserText(JSON.stringify({ ...scheduleResult.analysis, exportedAt: new Date().toISOString(), source: { name: scheduleName, diagnostics: scheduleResult.parsed.diagnostics, ignoredLines: scheduleResult.parsed.ignoredLines } }, null, 2), `can-schedule-${Date.now()}.json`, 'application/json;charset=utf-8');
  };

  return <div className="space-y-5">
    <section>
      <h2 className="mb-1 text-sm font-medium text-gray-200">单帧经典 CAN 分析</h2>
      <p className="mb-3 text-[10px] text-gray-600">标准帧/扩展帧长度与理论最坏位填充估算；不把计算值伪装成实测波形。</p>
      <div className="mb-3 grid gap-2 sm:grid-cols-2"><label className="text-[11px] text-gray-500">CAN ID（HEX）<input aria-label="单帧 CAN ID" value={id} onChange={(event) => setId(event.target.value)} className="field mt-1" /></label><label className="text-[11px] text-gray-500">波特率 bit/s<input aria-label="CAN 波特率" type="number" value={bitRate} onChange={(event) => setBitRate(event.target.value)} className="field mt-1" /></label></div>
      <label className="mb-3 flex items-center gap-2 text-xs text-gray-400"><input type="checkbox" checked={extended} onChange={(event) => setExtended(event.target.checked)} />29 位扩展帧</label>
      <label className="mb-3 block text-[11px] text-gray-500">数据字节（最大 8 字节）<textarea aria-label="单帧 CAN 数据" value={data} onChange={(event) => setData(event.target.value)} rows={3} className="field mt-1 resize-none font-mono" /></label>
      {frameResult.error && <p role="alert" className="mb-3 rounded border border-red-500/20 bg-red-500/5 px-3 py-2 text-xs text-red-300">{frameResult.error}</p>}
      {frameResult.value && <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3"><Value label="规范 ID" value={frameResult.value.idHex} /><Value label="DLC / 数据" value={`${frameResult.value.dlc} / ${formatHex(frameResult.value.data) || '无'}`} /><Value label="基础 / 最坏长度" value={`${frameResult.value.baseBits} / ${frameResult.value.worstCaseBits} bit`} /><Value label="理论发送时间" value={`${frameResult.value.durationUs.toFixed(2)}–${frameResult.value.worstDurationUs.toFixed(2)} µs`} /></div>}
    </section>

    <section className="border-t border-[#30363d] pt-4">
      <div className="flex flex-wrap items-start gap-2"><div className="mr-auto"><h2 className="text-sm font-medium text-gray-200">周期报文负载与响应时间</h2><p className="mt-1 text-[10px] text-gray-600">真实 CSV 坏行隔离；按经典 CAN 固定优先级、非抢占阻塞和释放抖动计算理论最坏响应。</p></div><label className="cursor-pointer rounded border border-[#30363d] px-3 py-2 text-[10px] text-gray-400">导入 CSV<input aria-label="导入 CAN 报文清单" type="file" accept=".csv,text/csv,text/plain" className="hidden" onChange={(event) => { void importSchedule(event.target.files?.[0]); event.target.value = ''; }} /></label></div>
      <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_12rem]"><label className="text-[10px] text-gray-500">CSV：name,id,format,dlc,period_ms[,deadline_ms,jitter_ms]<textarea aria-label="CAN 周期报文清单" value={schedule} onChange={(event) => { setSchedule(event.target.value); setScheduleName('pasted.csv'); setFileError(''); }} rows={8} className="field mt-1 resize-y font-mono text-[11px]" /></label><div className="space-y-2"><label className="block text-[10px] text-gray-500">突发分析窗口 ms<input aria-label="CAN 突发分析窗口" type="number" min="0.001" max="60000" value={windowMs} onChange={(event) => setWindowMs(event.target.value)} className="field mt-1" /></label><p className="rounded border border-[#30363d] p-2 text-[10px] leading-5 text-gray-600">deadline_ms 缺失时使用周期并明确标记；当前只支持经典 CAN，CAN FD 不会按经典帧静默计算。</p></div></div>
      {(fileError || scheduleResult.error) && <p role="alert" className="mt-2 rounded border border-red-500/20 bg-red-500/5 px-3 py-2 text-xs text-red-300">{fileError || scheduleResult.error}</p>}
      {scheduleResult.parsed && scheduleResult.parsed.diagnostics.length > 0 && <div className="mt-2 max-h-28 overflow-auto rounded border border-yellow-500/20 bg-yellow-500/5 p-2 text-[10px] text-yellow-200"><b>{scheduleResult.parsed.diagnostics.length} 行未参与计算</b>{scheduleResult.parsed.diagnostics.slice(0, 50).map((item) => <p key={`${item.sourceLine}-${item.message}`} className="mt-1">行 {item.sourceLine}：{item.message}</p>)}</div>}
      {scheduleResult.analysis && <div className="mt-3 space-y-3">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-6"><Value label="有效报文" value={scheduleResult.analysis.messageCount} /><Value label="平均最坏负载" value={`${scheduleResult.analysis.averageLoadPercent.toFixed(2)}%`} /><Value label={`${scheduleResult.analysis.windowMs} ms 同步窗口上界`} value={`${scheduleResult.analysis.synchronizedWindowLoadPercent.toFixed(2)}%`} /><Value label="同步突发清空时间" value={us(scheduleResult.analysis.synchronizedBurstDurationUs)} /><Value label="截止期通过 / 失败" value={`${scheduleResult.analysis.schedulableCount} / ${scheduleResult.analysis.missedDeadlineCount}`} /><Value label="负载提示" value={riskLabels[scheduleResult.analysis.risk]} /></div>
        <div className="max-h-80 overflow-auto rounded border border-[#30363d]"><table className="w-full min-w-[1100px] text-left text-[10px]"><thead className="sticky top-0 bg-[#0d1117] text-gray-500"><tr><th className="px-2 py-2">优先级</th><th>名称 / ID</th><th>DLC</th><th>周期 / 截止 / 抖动</th><th>最坏帧</th><th>阻塞</th><th>干扰</th><th>响应</th><th>最坏延迟</th><th>判定</th></tr></thead><tbody>{scheduleResult.analysis.messages.map((item) => <tr key={`${item.sourceLine}-${item.name}`} className="border-t border-[#30363d]/60"><td className="px-2 py-1.5">{item.priority}</td><td>{item.name}<br/><code>{item.idHex}{item.extended ? ' EXT' : ''}</code></td><td>{item.dlc}</td><td>{item.periodMs} / {item.deadlineMs}{item.deadlineExplicit ? '' : '*'} / {item.jitterMs} ms</td><td>{item.worstCaseBits} bit<br/>{us(item.transmissionTimeUs)}</td><td>{us(item.blockingTimeUs)}</td><td>{us(item.interferenceTimeUs)}</td><td>{us(item.responseTimeUs)}</td><td>{us(item.worstLatencyUs)}</td><td className={item.schedulable ? 'text-green-400' : 'text-red-400'}>{item.schedulable ? '满足' : '不满足'}</td></tr>)}</tbody></table></div>
        <p className="text-[10px] text-gray-600">* 截止期未显式提供，使用周期。响应时间未收敛时按不满足处理。</p>
        <div className="rounded border border-yellow-500/20 bg-yellow-500/5 p-2 text-[10px] leading-5 text-yellow-200">{scheduleResult.analysis.notes.join(' ')}</div>
        <div className="flex justify-end gap-2"><button type="button" onClick={() => downloadBrowserText(`\uFEFF${canScheduleAnalysisCsv(scheduleResult.analysis!)}`, `can-response-${Date.now()}.csv`, 'text/csv;charset=utf-8')} className="rounded border border-[#30363d] px-3 py-1.5 text-[10px] text-gray-400">导出 CSV</button><button type="button" onClick={exportJson} className="rounded border border-[#30363d] px-3 py-1.5 text-[10px] text-gray-400">导出 JSON 证据</button></div>
      </div>}
    </section>
  </div>;
}

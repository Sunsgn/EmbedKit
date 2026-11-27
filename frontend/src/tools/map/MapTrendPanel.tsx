import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileUp, X } from 'lucide-react';
import { downloadBrowserText } from '../../services/browserDownload';
import { analyzeMapInBackground, MAX_MAP_ANALYSIS_BYTES } from '../../services/mapAnalysisWorker';
import type { MapAnalysis } from '../../utils/mapAnalyzer';
import { buildMapTrend, mapTrendCsv, MAP_TREND_METRICS, MAX_MAP_TREND_VERSIONS } from './mapTrend';

interface TrendItem { id: string; version: string; fileName: string; analysis: MapAnalysis }
const signed = (value: number | null) => value === null ? '不可比' : `${value > 0 ? '+' : ''}${value.toLocaleString()} B`;

export default function MapTrendPanel() {
  const [items, setItems] = useState<TrendItem[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const trend = useMemo(() => {
    if (items.length < 2) return { value: null, error: '' };
    try { return { value: buildMapTrend(items), error: '' }; }
    catch (reason) { return { value: null, error: reason instanceof Error ? reason.message : String(reason) }; }
  }, [items]);

  const importFiles = async (selected: FileList | null) => {
    const files = Array.from(selected ?? []);
    if (!files.length) return;
    const available = MAX_MAP_TREND_VERSIONS - items.length;
    if (files.length > available) { setErrors([`最多保留 ${MAX_MAP_TREND_VERSIONS} 个版本，当前还可导入 ${available} 个`]); return; }
    const controller = new AbortController();
    active.current?.abort();
    active.current = controller;
    setBusy(true); setErrors([]);
    const loaded: TrendItem[] = [], failures: string[] = [];
    for (const [index, file] of files.entries()) {
      if (controller.signal.aborted) break;
      setProgress(`${index + 1}/${files.length} · ${file.name}`);
      if (file.size > MAX_MAP_ANALYSIS_BYTES) { failures.push(`${file.name}：超过 16 MiB 上限`); continue; }
      try {
        const result = await analyzeMapInBackground(await file.text(), { signal: controller.signal });
        loaded.push({ id: `${Date.now()}-${index}-${file.name}`, version: file.name.replace(/\.map$/i, '').slice(0, 80), fileName: file.name, analysis: result.analysis });
      } catch (reason) {
        if (reason instanceof DOMException && reason.name === 'AbortError') break;
        failures.push(`${file.name}：${reason instanceof Error ? reason.message : String(reason)}`);
      }
    }
    if (!controller.signal.aborted) { setItems((current) => [...current, ...loaded]); setErrors(failures); }
    if (active.current === controller) active.current = null;
    setBusy(false); setProgress('');
  };
  const move = (index: number, direction: -1 | 1) => setItems((current) => {
    const target = index + direction;
    if (target < 0 || target >= current.length) return current;
    const next = [...current], [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    return next;
  });

  return <section className="mt-3 rounded border border-[#30363d] bg-[#0d1117] p-3">
    <div className="flex flex-wrap items-start gap-2"><div className="mr-auto"><h3 className="text-xs font-medium text-gray-200">连续版本 MAP 趋势</h3><p className="mt-1 text-[10px] text-gray-600">按导入顺序比较最多 20 个构建；工具链口径或解析证据变化时中断相邻增量。</p></div>
      <label className="cursor-pointer rounded border border-[#30363d] px-3 py-2 text-[10px] text-gray-400"><FileUp size={11} className="mr-1 inline" />批量导入 MAP<input aria-label="批量导入 MAP 趋势" type="file" multiple accept=".map,text/plain" className="hidden" disabled={busy} onChange={(event) => { void importFiles(event.target.files); event.target.value = ''; }} /></label>
      {busy && <button onClick={() => active.current?.abort()} className="rounded border border-red-500/30 px-3 py-2 text-[10px] text-red-300">取消 {progress}</button>}
    </div>
    {errors.length > 0 && <div role="alert" className="mt-2 rounded border border-yellow-500/20 bg-yellow-500/5 p-2 text-[10px] text-yellow-200">{errors.map((error) => <p key={error}>{error}</p>)}</div>}
    {items.length > 0 && <div className="mt-2 space-y-1">{items.map((item, index) => <div key={item.id} className="flex flex-wrap items-center gap-2 rounded border border-[#30363d] px-2 py-1.5 text-[10px]"><span className="w-5 text-gray-600">{index + 1}</span><input aria-label={`MAP 趋势版本 ${index + 1}`} value={item.version} onChange={(event) => setItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, version: event.target.value.slice(0, 80) } : entry))} className="field max-w-48 py-1" /><span className="min-w-0 flex-1 truncate text-gray-500">{item.fileName} · {item.analysis.formatLabel} · 覆盖 {item.analysis.coverage.score}%</span><button aria-label={`上移 ${item.version}`} disabled={index === 0} onClick={() => move(index, -1)} className="disabled:opacity-20">↑</button><button aria-label={`下移 ${item.version}`} disabled={index === items.length - 1} onClick={() => move(index, 1)} className="disabled:opacity-20">↓</button><button aria-label={`移除 ${item.version}`} onClick={() => setItems((current) => current.filter((entry) => entry.id !== item.id))}><X size={11} /></button></div>)}</div>}
    {trend.error && <p role="alert" className="mt-2 text-xs text-red-300">{trend.error}</p>}
    {trend.value && <div className="mt-3">
      <div className="flex flex-wrap items-center gap-3 text-[10px] text-gray-500"><span>版本 {trend.value.pointCount}</span><span>可比相邻区间 {trend.value.comparableTransitions}/{trend.value.pointCount - 1}</span><button onClick={() => downloadBrowserText(JSON.stringify({ ...trend.value, exportedAt: new Date().toISOString() }, null, 2), `map-trend-${Date.now()}.json`, 'application/json;charset=utf-8')} className="ml-auto flex items-center gap-1 rounded border border-[#30363d] px-2 py-1"><Download size={10} />JSON 证据</button><button onClick={() => downloadBrowserText(`\uFEFF${mapTrendCsv(trend.value!)}`, `map-trend-${Date.now()}.csv`, 'text/csv;charset=utf-8')} className="flex items-center gap-1 rounded border border-[#30363d] px-2 py-1"><Download size={10} />CSV</button></div>
      {trend.value.warnings.length > 0 && <div className="mt-2 rounded border border-yellow-500/20 bg-yellow-500/5 p-2 text-[10px] text-yellow-200">{trend.value.warnings.map((warning) => <p key={warning}>{warning}</p>)}</div>}
      <div className="mt-2 max-h-72 overflow-auto rounded border border-[#30363d]"><table className="w-full min-w-[900px] text-left text-[10px]"><thead className="sticky top-0 bg-[#080b0f] text-gray-500"><tr><th className="px-2 py-2">版本</th><th>格式 / 证据</th>{MAP_TREND_METRICS.map((metric) => <th key={metric}>{metric}</th>)}</tr></thead><tbody>{trend.value.points.map((point) => <tr key={point.version} className="border-t border-[#30363d]/60"><td className="px-2 py-2">{point.version}</td><td>{point.formatLabel}<br/>{point.coverage}% / {point.confidence}</td>{MAP_TREND_METRICS.map((metric) => <td key={metric}><span>{point.totals[metric].toLocaleString()} B</span><br/><span className={point.deltas[metric] === null ? 'text-yellow-400' : (point.deltas[metric] ?? 0) > 0 ? 'text-red-300' : 'text-green-300'}>{point.index === 0 ? '基准' : signed(point.deltas[metric])}</span></td>)}</tr>)}</tbody></table></div>
    </div>}
  </section>;
}

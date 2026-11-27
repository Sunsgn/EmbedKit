import { useMemo, useState } from 'react';
import { Download, FileUp } from 'lucide-react';
import { formatHex } from '../../utils/embeddedTools';
import {
  analyzeBinaryImage,
  binaryAnalysisEvidence,
  binaryComparisonCsv,
  compareBinaryImages,
  MAX_BINARY_BYTES,
} from './bin';

const formatSize = (value: number) => value >= 1024 * 1024 ? `${(value / 1024 / 1024).toFixed(2)} MiB` : value >= 1024 ? `${(value / 1024).toFixed(2)} KiB` : `${value} B`;
const hexAddress = (value: number) => `0x${value.toString(16).toUpperCase().padStart(8, '0')}`;
function parseInteger(value: string, label: string) {
  const normalized = value.trim();
  if (!/^(?:0x[0-9a-f]+|\d+)$/i.test(normalized)) throw new Error(`${label}必须是十进制或 0x 十六进制整数`);
  const parsed = Number.parseInt(normalized, normalized.toLowerCase().startsWith('0x') ? 16 : 10);
  if (!Number.isSafeInteger(parsed)) throw new Error(`${label}超出安全整数范围`);
  return parsed;
}
function Value({ label, value }: { label: string; value: string }) {
  return <div className="rounded-lg bg-[#0d1117] px-3 py-2"><span className="block text-[10px] text-gray-600">{label}</span><code className="mt-1 block break-all text-xs text-gray-200">{value}</code></div>;
}
function download(content: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

export default function BinaryTool() {
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [name, setName] = useState('');
  const [baseInput, setBaseInput] = useState('0x00000000');
  const [baseline, setBaseline] = useState<Uint8Array | null>(null);
  const [baselineName, setBaselineName] = useState('');
  const [baselineBaseInput, setBaselineBaseInput] = useState('0x00000000');
  const [minimumStringInput, setMinimumStringInput] = useState('4');
  const [entropyWindowInput, setEntropyWindowInput] = useState('4096');
  const [loadError, setLoadError] = useState('');

  const result = useMemo(() => {
    if (!bytes) return { value: null, error: '' };
    try {
      return { value: analyzeBinaryImage(bytes, parseInteger(baseInput, '基地址'), parseInteger(minimumStringInput, '字符串最小长度'), parseInteger(entropyWindowInput, '熵窗口')), error: '' };
    } catch (reason) {
      return { value: null, error: reason instanceof Error ? reason.message : String(reason) };
    }
  }, [baseInput, bytes, entropyWindowInput, minimumStringInput]);
  const comparison = useMemo(() => {
    if (!bytes || !baseline) return { value: null, error: '' };
    try {
      return { value: compareBinaryImages(baseline, parseInteger(baselineBaseInput, '基线基地址'), bytes, parseInteger(baseInput, '当前基地址')), error: '' };
    } catch (reason) {
      return { value: null, error: reason instanceof Error ? reason.message : String(reason) };
    }
  }, [baseInput, baseline, baselineBaseInput, bytes]);

  const load = async (file: File | undefined, kind: 'current' | 'baseline') => {
    if (!file) return;
    setLoadError('');
    if (file.size > MAX_BINARY_BYTES) {
      setLoadError(`BIN 文件超过 ${formatSize(MAX_BINARY_BYTES)} 分析上限`);
      return;
    }
    try {
      const loaded = new Uint8Array(await file.arrayBuffer());
      if (kind === 'current') { setBytes(loaded); setName(file.name); }
      else { setBaseline(loaded); setBaselineName(file.name); }
    } catch (reason) {
      setLoadError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  return <>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="flex min-h-28 cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-[#30363d] bg-[#0d1117] text-sm text-gray-500 hover:border-blue-500/40"><FileUp size={22} className="mb-2" />{name || '选择当前 BIN（本地读取，不上传）'}<span className="mt-1 text-[10px]">最大 16 MiB</span><input type="file" accept=".bin,application/octet-stream" className="hidden" onChange={(event) => void load(event.target.files?.[0], 'current')} /></label>
      <label className="flex min-h-28 cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-[#30363d] bg-[#0d1117] text-sm text-gray-500 hover:border-blue-500/40"><FileUp size={22} className="mb-2" />{baselineName || '可选：选择基线 BIN 做版本对比'}<span className="mt-1 text-[10px]">不会猜测两个文件的加载地址</span><input type="file" accept=".bin,application/octet-stream" className="hidden" onChange={(event) => void load(event.target.files?.[0], 'baseline')} /></label>
    </div>
    {loadError && <p role="alert" className="mt-3 rounded border border-red-500/20 bg-red-500/5 px-3 py-2 text-xs text-red-300">{loadError}</p>}
    <div className="mt-3 grid gap-2 sm:grid-cols-4">
      <label className="text-[10px] text-gray-500">当前基地址<input aria-label="当前 BIN 基地址" value={baseInput} onChange={(event) => setBaseInput(event.target.value)} className="field mt-1 font-mono" /></label>
      <label className="text-[10px] text-gray-500">基线基地址<input aria-label="基线 BIN 基地址" value={baselineBaseInput} onChange={(event) => setBaselineBaseInput(event.target.value)} className="field mt-1 font-mono" /></label>
      <label className="text-[10px] text-gray-500">字符串最小长度（4–64）<input aria-label="字符串最小长度" value={minimumStringInput} onChange={(event) => setMinimumStringInput(event.target.value)} className="field mt-1" /></label>
      <label className="text-[10px] text-gray-500">熵窗口字节数（256–1 MiB）<input aria-label="熵窗口字节数" value={entropyWindowInput} onChange={(event) => setEntropyWindowInput(event.target.value)} className="field mt-1" /></label>
    </div>
    {result.error && <p role="alert" className="mt-3 text-xs text-red-400">{result.error}</p>}
    {!bytes && <p className="mt-3 text-xs text-gray-600">导入后可定位空白区、字符串、熵窗口、固定文件头及版本差异；基地址始终由用户明确提供。</p>}
    {result.value && <>
      <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <Value label="文件大小 / 地址范围" value={`${formatSize(result.value.summary.size)} / ${hexAddress(result.value.baseAddress)}–${result.value.endAddress === null ? '空' : hexAddress(result.value.endAddress)}`} />
        <Value label="CRC32" value={`0x${result.value.summary.crc32.toString(16).padStart(8, '0').toUpperCase()}`} />
        <Value label="00 / FF 字节" value={`${result.value.summary.zeroBytes} / ${result.value.summary.erasedBytes}`} />
        <Value label="整体熵" value={`${result.value.entropy.toFixed(4)} bit/byte`} />
        <Value label="头部 32 字节" value={formatHex(result.value.summary.head) || '空'} />
        <Value label="尾部 16 字节" value={formatHex(result.value.summary.tail) || '空'} />
        <Value label="空白区 / 字符串" value={`${result.value.blankRuns.length}${result.value.blankRunsTruncated ? '+' : ''} / ${result.value.strings.length}${result.value.stringsTruncated ? '+' : ''}`} />
        <Value label="文件头证据" value={result.value.signatures.map((item) => item.label).join('；') || '未匹配已知固定文件头'} />
      </div>
      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <div className="max-h-64 overflow-auto rounded border border-[#30363d]"><table className="w-full min-w-[460px] text-left text-[10px]"><thead className="sticky top-0 bg-[#0d1117] text-gray-500"><tr><th className="px-3 py-2">空白值</th><th>地址</th><th>偏移</th><th>长度</th></tr></thead><tbody>{result.value.blankRuns.map((item) => <tr key={`${item.offset}-${item.value}`} className="border-t border-[#30363d]/60"><td className="px-3 py-2 font-mono">{item.value === 0xff ? 'FF' : '00'}</td><td className="font-mono">{hexAddress(item.address)}</td><td>{item.offset}</td><td>{formatSize(item.length)}</td></tr>)}</tbody></table></div>
        <div className="max-h-64 overflow-auto rounded border border-[#30363d]"><table className="w-full min-w-[520px] text-left text-[10px]"><thead className="sticky top-0 bg-[#0d1117] text-gray-500"><tr><th className="px-3 py-2">地址</th><th>长度</th><th>ASCII 字符串</th></tr></thead><tbody>{result.value.strings.map((item) => <tr key={item.offset} className="border-t border-[#30363d]/60"><td className="px-3 py-2 font-mono">{hexAddress(item.address)}</td><td>{item.length}</td><td className="max-w-80 truncate font-mono" title={item.text}>{item.text}{item.truncated ? '…' : ''}</td></tr>)}</tbody></table></div>
      </div>
      <div className="mt-3 flex justify-end"><button onClick={() => download(JSON.stringify(binaryAnalysisEvidence(result.value!, name), null, 2), `bin-analysis-${Date.now()}.json`, 'application/json;charset=utf-8')} className="flex items-center gap-1 rounded border border-[#30363d] px-3 py-2 text-xs text-gray-300"><Download size={13} />导出分析 JSON</button></div>
    </>}

    {comparison.error && <p role="alert" className="mt-3 text-xs text-red-400">{comparison.error}</p>}
    {comparison.value && <div className="mt-4 rounded border border-[#30363d] p-3">
      <div className="flex flex-wrap items-center gap-3 text-xs text-gray-400"><b className="text-gray-200">BIN 版本差异</b><span>新增 {comparison.value.addedBytes} B</span><span>删除 {comparison.value.removedBytes} B</span><span>变化 {comparison.value.changedBytes} B</span><span>区间 {comparison.value.totalRanges}{comparison.value.truncated ? '（证据已截断）' : ''}</span><button onClick={() => download(`\uFEFF${binaryComparisonCsv(comparison.value!)}`, `bin-diff-${Date.now()}.csv`, 'text/csv;charset=utf-8')} className="ml-auto flex items-center gap-1 rounded border border-[#30363d] px-3 py-1.5 text-[10px]"><Download size={11} />导出差异 CSV</button></div>
      <div className="mt-2 max-h-56 overflow-auto"><table className="w-full min-w-[480px] text-left text-[10px]"><thead className="text-gray-500"><tr><th>类型</th><th>起始地址</th><th>结束地址</th><th>长度</th></tr></thead><tbody>{comparison.value.ranges.map((item) => <tr key={`${item.kind}-${item.address}`} className="border-t border-[#30363d]/60"><td>{item.kind}</td><td className="font-mono">{hexAddress(item.address)}</td><td className="font-mono">{hexAddress(item.address + item.length - 1)}</td><td>{item.length}</td></tr>)}</tbody></table></div>
    </div>}
  </>;
}

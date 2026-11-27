import { useMemo, useState } from 'react';
import { Download, FileUp } from 'lucide-react';
import { buildSrecLayout, createSrecBinary, parseSrec, srecEvidence } from './srec';

const MAX_SREC_BYTES = 16 * 1024 * 1024;
const hexAddress = (value: number) => `0x${value.toString(16).toUpperCase().padStart(8, '0')}`;
const formatSize = (value: number) => value >= 1024 * 1024 ? `${(value / 1024 / 1024).toFixed(2)} MiB` : value >= 1024 ? `${(value / 1024).toFixed(2)} KiB` : `${value} B`;

function parseInteger(value: string, label: string) {
  const normalized = value.trim();
  if (!/^(?:0x[0-9a-f]+|\d+)$/i.test(normalized)) throw new Error(`${label}必须是十进制或 0x 十六进制整数`);
  const parsed = Number.parseInt(normalized, normalized.toLowerCase().startsWith('0x') ? 16 : 10);
  if (!Number.isSafeInteger(parsed)) throw new Error(`${label}超出安全整数范围`);
  return parsed;
}

function download(content: BlobPart, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function Value({ label, value }: { label: string; value: string }) {
  return <div className="rounded-lg bg-[#0d1117] px-3 py-2"><span className="block text-[10px] text-gray-600">{label}</span><code className="mt-1 block break-all text-xs text-gray-200">{value}</code></div>;
}

export default function SrecTool() {
  const [source, setSource] = useState('S1137AF0000102030405060708090A0B0C0D0E0F0A\nS5030001FB\nS9030000FC');
  const [fileName, setFileName] = useState('');
  const [loadError, setLoadError] = useState('');
  const [startInput, setStartInput] = useState('');
  const [endInput, setEndInput] = useState('');
  const [fillInput, setFillInput] = useState('0xFF');
  const result = useMemo(() => {
    try {
      const value = parseSrec(source);
      return { value, layout: buildSrecLayout(value), error: '' };
    } catch (reason) {
      return { value: null, layout: null, error: reason instanceof Error ? reason.message : String(reason) };
    }
  }, [source]);
  const binaryExport = useMemo(() => {
    if (!result.value?.dataBytes) return { value: null, error: '' };
    try {
      return {
        value: createSrecBinary(
          result.value,
          parseInteger(startInput || hexAddress(result.value.minAddress), '起始地址'),
          parseInteger(endInput || hexAddress(result.value.maxAddress), '结束地址'),
          parseInteger(fillInput, '填充值'),
        ),
        error: '',
      };
    } catch (reason) {
      return { value: null, error: reason instanceof Error ? reason.message : String(reason) };
    }
  }, [endInput, fillInput, result.value, startInput]);

  const updateSource = (value: string) => {
    setSource(value);
    setStartInput('');
    setEndInput('');
  };
  const importFile = async (file?: File) => {
    if (!file) return;
    setLoadError('');
    if (file.size > MAX_SREC_BYTES) {
      setLoadError('SREC 文件超过 16 MiB 上限');
      return;
    }
    try {
      updateSource(await file.text());
      setFileName(file.name);
    } catch (reason) {
      setLoadError(reason instanceof Error ? reason.message : String(reason));
    }
  };
  const exportEvidence = () => {
    if (!result.value || !binaryExport.value) return;
    download(JSON.stringify(srecEvidence(result.value, binaryExport.value, fileName || undefined), null, 2), `srec-layout-${Date.now()}.json`, 'application/json;charset=utf-8');
  };

  return <>
    {fileName && <p className="mb-3 rounded border border-blue-500/20 bg-blue-500/5 px-3 py-2 text-xs text-blue-300">{fileName}</p>}
    {loadError && <p role="alert" className="mb-3 rounded border border-red-500/20 bg-red-500/5 px-3 py-2 text-xs text-red-300">{loadError}</p>}
    <label className="mb-3 block text-[11px] text-gray-500">Motorola SREC 内容
      <textarea aria-label="Motorola SREC 内容" value={source} onChange={(event) => updateSource(event.target.value)} rows={9} className="field mt-1 resize-y font-mono" />
    </label>
    <label className="mb-3 inline-flex cursor-pointer items-center gap-2 rounded border border-[#30363d] px-3 py-2 text-xs text-gray-400"><FileUp size={13} />导入 SREC 文件
      <input type="file" accept=".srec,.s19,.s28,.s37,.mot,text/plain" className="hidden" onChange={(event) => void importFile(event.target.files?.[0])} />
    </label>
    {result.error && <p role="alert" className="mb-3 rounded border border-red-500/20 bg-red-500/5 px-3 py-2 text-xs text-red-300">{result.error}</p>}
    {result.value && result.layout && <>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <Value label="记录 / 数据记录" value={`${result.value.records} / ${result.value.dataRecords}`} />
        <Value label="数据类型" value={result.value.dataTypes.join(', ') || '无'} />
        <Value label="有效数据 / 地址跨度" value={`${formatSize(result.value.dataBytes)} / ${formatSize(result.layout.spanBytes)}`} />
        <Value label="地址范围" value={result.value.dataBytes ? `${hexAddress(result.value.minAddress)}–${hexAddress(result.value.maxAddress)}` : '无数据'} />
        <Value label="段 / 空洞" value={`${result.layout.segments.length} / ${result.layout.gaps.length}`} />
        <Value label="计数 / 终止 / 入口" value={`${result.value.countRecordType ?? '无'}=${result.value.countRecord ?? '—'} / ${result.value.terminationType ?? '无'} / ${result.value.startAddress === undefined ? '未声明' : hexAddress(result.value.startAddress)}`} />
      </div>

      {result.value.headers.length > 0 && <div className="mt-3 rounded border border-[#30363d] p-3 text-[10px] text-gray-400">{result.value.headers.map((header) => <p key={header.line}>S0 第 {header.line} 行 · 地址 {hexAddress(header.address)} · <code>{header.text || '空'}</code></p>)}</div>}
      {result.value.warnings.length > 0 && <div className="mt-3 rounded border border-yellow-500/20 bg-yellow-500/5 p-3 text-[10px] text-yellow-200">{result.value.warnings.map((warning) => <p key={warning}>{warning}</p>)}</div>}

      {result.value.dataBytes > 0 && <div className="mt-3 max-h-64 overflow-auto rounded border border-[#30363d]"><table className="w-full min-w-[620px] text-left text-[10px]">
        <thead className="sticky top-0 bg-[#0d1117] text-gray-500"><tr><th className="px-3 py-2">类型</th><th>起始地址</th><th>结束地址</th><th>长度</th><th>证据</th></tr></thead>
        <tbody>
          {result.layout.segments.map((item) => <tr key={`segment-${item.startAddress}`} className="border-t border-[#30363d]/60"><td className="px-3 py-2 text-green-400">数据段</td><td className="font-mono">{hexAddress(item.startAddress)}</td><td className="font-mono">{hexAddress(item.endAddress)}</td><td>{formatSize(item.length)}</td><td className="font-mono">CRC32 0x{item.crc32.toString(16).toUpperCase().padStart(8, '0')}</td></tr>)}
          {result.layout.gaps.map((item) => <tr key={`gap-${item.startAddress}`} className="border-t border-[#30363d]/60"><td className="px-3 py-2 text-yellow-400">地址空洞</td><td className="font-mono">{hexAddress(item.startAddress)}</td><td className="font-mono">{hexAddress(item.endAddress)}</td><td>{formatSize(item.length)}</td><td>导出 BIN 时才按指定值填充</td></tr>)}
        </tbody>
      </table></div>}

      {result.value.overlaps.length > 0 && <div className="mt-3 rounded border border-yellow-500/20 bg-yellow-500/5 p-3 text-[10px] text-yellow-200"><p className="font-medium">发现 {result.value.overlaps.length} 处同值重复覆盖</p>{result.value.overlaps.map((item, index) => <p key={`${item.address}-${index}`} className="mt-1 font-mono">{hexAddress(item.address)} +{item.length} B：第 {item.previousLine} 行 → 第 {item.currentLine} 行</p>)}</div>}

      {result.value.dataBytes > 0 && <div className="mt-3 rounded border border-[#30363d] bg-[#0d1117] p-3">
        <p className="text-xs text-gray-300">BIN 导出范围</p><p className="mt-1 text-[10px] text-gray-600">地址必须位于实际 SREC 范围内，最大 16 MiB；空洞填充值不计入有效数据。</p>
        <div className="mt-2 grid gap-2 sm:grid-cols-3">
          <label className="text-[10px] text-gray-500">起始地址<input aria-label="SREC BIN 起始地址" value={startInput || hexAddress(result.value.minAddress)} onChange={(event) => setStartInput(event.target.value)} className="field mt-1 font-mono" /></label>
          <label className="text-[10px] text-gray-500">结束地址（含）<input aria-label="SREC BIN 结束地址" value={endInput || hexAddress(result.value.maxAddress)} onChange={(event) => setEndInput(event.target.value)} className="field mt-1 font-mono" /></label>
          <label className="text-[10px] text-gray-500">空洞填充值<input aria-label="SREC BIN 填充值" value={fillInput} onChange={(event) => setFillInput(event.target.value)} className="field mt-1 font-mono" /></label>
        </div>
        {binaryExport.error && <p role="alert" className="mt-2 text-xs text-red-400">{binaryExport.error}</p>}
        {binaryExport.value && <div className="mt-2 flex flex-wrap items-center gap-3 text-[10px] text-gray-500"><span>输出 {formatSize(binaryExport.value.bytes.length)}</span><span>真实数据 {formatSize(binaryExport.value.dataBytes)}</span><span>填充 {formatSize(binaryExport.value.fillBytes)}</span>
          <button onClick={() => download(Uint8Array.from(binaryExport.value!.bytes), 'firmware.bin', 'application/octet-stream')} className="ml-auto flex items-center gap-1 rounded bg-blue-600 px-3 py-2 text-xs text-white"><Download size={13} />导出 BIN</button>
          <button onClick={exportEvidence} className="flex items-center gap-1 rounded border border-[#30363d] px-3 py-2 text-xs text-gray-300"><Download size={13} />导出布局 JSON</button>
        </div>}
      </div>}
    </>}
  </>;
}

import { useMemo, useState } from 'react';
import { Download, FileUp } from 'lucide-react';
import { downloadBrowserText } from '../../services/browserDownload';
import type { FirmwareSegment } from './firmware';
import { firmwarePartitionValidationCsv, MAX_PARTITION_TABLE_BYTES, parseFirmwarePartitionCsv, validateFirmwarePartitions } from './firmwarePartitions';

const hex = (value: number) => `0x${value.toString(16).toUpperCase().padStart(8, '0')}`;

export default function FirmwarePartitionPanel({ segments }: { segments: FirmwareSegment[] }) {
  const [source, setSource] = useState('name,start_address,end_address,policy\nboot,0x08000000,0x08003FFF,allow\nreserved,0x08004000,0x08004FFF,deny\napp,0x08005000,0x0801FFFF,allow');
  const [fileName, setFileName] = useState('partition-table.csv');
  const [fileError, setFileError] = useState('');
  const result = useMemo(() => {
    try {
      const parsed = parseFirmwarePartitionCsv(source);
      return { parsed, validation: segments.length ? validateFirmwarePartitions(segments, parsed.partitions) : null, error: '' };
    } catch (reason) { return { parsed: null, validation: null, error: reason instanceof Error ? reason.message : String(reason) }; }
  }, [segments, source]);
  const importFile = async (file?: File) => {
    if (!file) return;
    if (file.size > MAX_PARTITION_TABLE_BYTES) { setFileError('分区表超过 256 KiB 上限'); return; }
    try { setSource(await file.text()); setFileName(file.name); setFileError(''); }
    catch { setFileError('无法读取分区表文件'); }
  };
  return <section className="mb-4 rounded border border-[#30363d] bg-[#0d1117] p-3">
    <div className="flex flex-wrap items-start gap-2"><div className="mr-auto"><h3 className="text-xs font-medium text-gray-300">固件分区约束</h3><p className="mt-1 text-[10px] text-gray-600">平台无关 CSV；端点包含。固件段必须完整位于 allow 分区且不得接触 deny 分区。</p></div><label className="cursor-pointer rounded border border-[#30363d] px-3 py-2 text-[10px] text-gray-400"><FileUp size={11} className="mr-1 inline" />导入分区表<input aria-label="导入固件分区表" type="file" accept=".csv,text/csv,text/plain" className="hidden" onChange={(event) => void importFile(event.target.files?.[0])} /></label></div>
    <label className="mt-2 block text-[10px] text-gray-500">name,start_address,end_address,policy<textarea aria-label="固件分区表" value={source} onChange={(event) => { setSource(event.target.value); setFileName('pasted.csv'); setFileError(''); }} rows={6} className="field mt-1 resize-y font-mono" /></label>
    {(fileError || result.error) && <p role="alert" className="mt-2 text-xs text-red-300">{fileError || result.error}</p>}
    {result.parsed && result.parsed.diagnostics.length > 0 && <div className="mt-2 rounded border border-yellow-500/20 bg-yellow-500/5 p-2 text-[10px] text-yellow-200">{result.parsed.diagnostics.map((item) => <p key={`${item.sourceLine}-${item.message}`}>行 {item.sourceLine}：{item.message}</p>)}</div>}
    {!segments.length && result.parsed && <p className="mt-2 text-[10px] text-gray-600">分区表已解析 {result.parsed.partitions.length} 项；导入固件后自动校验，不要求创建项目。</p>}
    {result.validation && <div className="mt-3">
      <div className="flex flex-wrap items-center gap-3 text-[10px] text-gray-500"><b className={result.validation.valid ? 'text-green-300' : 'text-red-300'}>{result.validation.valid ? '全部固件段满足分区约束' : '存在分区约束违规'}</b><span>分区 {result.validation.partitionCount}</span><span>固件段 {result.validation.segmentCount}</span><button onClick={() => downloadBrowserText(JSON.stringify({ ...result.validation, source: fileName, exportedAt: new Date().toISOString() }, null, 2), `firmware-partitions-${Date.now()}.json`, 'application/json;charset=utf-8')} className="ml-auto flex items-center gap-1 rounded border border-[#30363d] px-2 py-1"><Download size={10} />JSON 证据</button><button onClick={() => downloadBrowserText(`\uFEFF${firmwarePartitionValidationCsv(result.validation!)}`, `firmware-partitions-${Date.now()}.csv`, 'text/csv;charset=utf-8')} className="flex items-center gap-1 rounded border border-[#30363d] px-2 py-1"><Download size={10} />CSV</button></div>
      <div className="mt-2 max-h-48 overflow-auto rounded border border-[#30363d]"><table className="w-full min-w-[720px] text-left text-[10px]"><thead className="sticky top-0 bg-[#080b0f] text-gray-500"><tr><th className="px-2 py-2">固件段</th><th>地址范围</th><th>字节</th><th>状态</th><th>依据</th></tr></thead><tbody>{result.validation.rows.map((row) => <tr key={`${row.name}-${row.startAddress}`} className="border-t border-[#30363d]/60"><td className="px-2 py-2">{row.name}</td><td className="font-mono">{hex(row.startAddress)}–{hex(row.endAddress)}</td><td>{row.bytes}</td><td className={row.status === 'valid' ? 'text-green-300' : 'text-red-300'}>{row.status}</td><td>{row.message}</td></tr>)}</tbody></table></div>
    </div>}
  </section>;
}

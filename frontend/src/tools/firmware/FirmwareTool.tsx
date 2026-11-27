import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, FileUp, Plus, Trash2 } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import ToolResultRow from "../../features/toolbox/ToolResultRow";
import { readLocalFileBytes, revokeLocalPath } from "../../services/localFiles";
import { parseBuildArtifactRouteState, routeStateContext, saveBuildAnalysisRecord, type BuildAnalysisContext } from "../../services/buildAnalysisRecords";
import { createFirmwareIdentityRecords } from "../../services/firmwareIdentity";
import { saveFirmwareArtifactIdentity } from "../../services/productStorage";
import BuildAnalysisAssociation from "../../features/project/BuildAnalysisAssociation";
import { crc32 } from "../../utils/embeddedTools";
import { buildFirmwareManifest, compareFirmware, compareFirmwareSegmentSets, cropFirmware, decodeFirmwareArtifact, decodeFirmwareArtifacts, encodeIntelHex, encodeSrec, firmwareComparisonCsv, firmwareComparisonMarkdown, firmwareSetComparisonCsv, mergeFirmware, MAX_FIRMWARE_BATCH_BYTES, MAX_FIRMWARE_FILE_BYTES, splitFirmware, type OverlapPolicy } from "./firmware";
import { downloadBrowserBytes, downloadBrowserText } from '../../services/browserDownload';
import FirmwarePartitionPanel from './FirmwarePartitionPanel';

interface SegmentRow {
  id: number;
  name: string;
  address: string;
  bytes: Uint8Array | null;
  format?: string;
  compareGroup?: 'baseline' | 'current';
}
const parseAddress = (value: string) =>
  Number.parseInt(value.trim().replace(/^0x/i, ""), 16);
const crc = (value: number) =>
  `0x${value.toString(16).padStart(8, "0").toUpperCase()}`;
const MAX_BIN_BYTES = MAX_FIRMWARE_FILE_BYTES;
function download(bytes: Uint8Array) {
  downloadBrowserBytes(bytes, 'merged.bin');
}
function downloadManifest(content: object) { downloadBrowserText(JSON.stringify(content, null, 2), 'firmware-manifest.json', 'application/json;charset=utf-8'); }

export default function FirmwareTool() {
  const location = useLocation(), navigate = useNavigate(), consumedIncoming = useRef(false);
  const [segments, setSegments] = useState<SegmentRow[]>([
    { id: 1, name: "boot.bin", address: "08000000", bytes: null },
    { id: 2, name: "app.bin", address: "08010000", bytes: null },
  ]);
  const [policy, setPolicy] = useState<OverlapPolicy>("reject"),
    [fill, setFill] = useState("FF"),
    [leftId, setLeftId] = useState(1),
    [rightId, setRightId] = useState(2);
  const [cropStart, setCropStart] = useState(''), [cropEnd, setCropEnd] = useState(''), [chunkSize, setChunkSize] = useState('65536');
  const [loadError, setLoadError] = useState(''), [progress, setProgress] = useState<number | null>(null), [importedBuild, setImportedBuild] = useState(false), [artifactWarnings, setArtifactWarnings] = useState<string[]>([]);
  const [identityNotice, setIdentityNotice] = useState(''), [identityError, setIdentityError] = useState('');
  const [associationContext, setAssociationContext] = useState<BuildAnalysisContext | null>(null), [associationRevision, setAssociationRevision] = useState(0);
  const loaded = useMemo(
    () =>
      segments.filter(
        (item): item is SegmentRow & { bytes: Uint8Array } =>
          item.bytes !== null,
      ),
    [segments],
  );
  const merge = useMemo(() => {
    if (!loaded.length) return { value: null, error: "" };
    try {
      return {
        value: mergeFirmware(
          loaded.map((item) => ({
            name: item.name,
            address: parseAddress(item.address),
            bytes: item.bytes,
          })),
          policy,
          Number.parseInt(fill, 16),
        ),
        error: "",
      };
    } catch (error) {
      return {
        value: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }, [fill, loaded, policy]);
  const comparison = useMemo(() => {
    const left = loaded.find((item) => item.id === leftId),
      right = loaded.find((item) => item.id === rightId);
    if (!left || !right || left.id === right.id)
      return { value: null, error: '' };
    try {
      return {
        value: compareFirmware(
          left.bytes,
          parseAddress(left.address),
          right.bytes,
          parseAddress(right.address),
        ),
        error: '',
      };
    } catch (error) {
      return {
        value: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }, [leftId, loaded, rightId]);
  const releaseComparison = useMemo(() => {
    const baseline = loaded.filter(item => item.compareGroup === 'baseline'), current = loaded.filter(item => item.compareGroup === 'current');
    if (!baseline.length || !current.length) return { value: null, error: '' };
    try { return { value: compareFirmwareSegmentSets(baseline.map(item => ({ name: item.name, address: parseAddress(item.address), bytes: item.bytes })), current.map(item => ({ name: item.name, address: parseAddress(item.address), bytes: item.bytes }))), error: '' }; }
    catch (reason) { return { value: null, error: reason instanceof Error ? reason.message : String(reason) }; }
  }, [loaded]);
  const processed = useMemo(() => {
    if (!merge.value) return { crop: null, chunks: [], error: '' };
    try { const start = cropStart.trim() ? parseAddress(cropStart) : merge.value.baseAddress, end = cropEnd.trim() ? parseAddress(cropEnd) : merge.value.endAddress, crop = cropFirmware(merge.value.bytes, merge.value.baseAddress, start, end); return { crop, chunks: splitFirmware(crop.bytes, crop.address, Number(chunkSize)), error: '' }; }
    catch (reason) { return { crop: null, chunks: [], error: reason instanceof Error ? reason.message : String(reason) }; }
  }, [chunkSize, cropEnd, cropStart, merge.value]);
  const update = (id: number, change: Partial<SegmentRow>) =>
    setSegments((current) =>
      current.map((item) => (item.id === id ? { ...item, ...change } : item)),
    );
  const recordIdentity = useCallback(async (name: string, bytes: Uint8Array, decodedFormat?: string, context: BuildAnalysisContext | null = null) => {
    setIdentityNotice(''); setIdentityError('');
    try {
      const records = await createFirmwareIdentityRecords({ fileName: name, bytes, decodedFormat, buildId: context?.buildId, artifactIndex: context?.artifactIndex, expectedSha256: context?.sha256 });
      await saveFirmwareArtifactIdentity(records.artifact, records.firmware);
      setIdentityNotice(`固件身份已保存 · SHA-256 ${records.firmware.sha256.slice(0, 16)}…`);
      return true;
    } catch (reason) {
      setIdentityError(reason instanceof Error ? reason.message : String(reason));
      return false;
    }
  }, []);
  const consumeSelection = useCallback(async (selectionId: string, name: string, context: BuildAnalysisContext | null = null) => {
    setAssociationContext(context);
    setLoadError(''); setProgress(0);
    try { const result = await readLocalFileBytes(selectionId, MAX_BIN_BYTES, setProgress), fileName = name || result.metadata.name; setSegments(current => current.map((item, index) => index === 0 ? { ...item, name: fileName, bytes: result.bytes } : item)); setImportedBuild(true); setProgress(100); const identitySaved = await recordIdentity(fileName, result.bytes, 'bin', context); if (context) { saveBuildAnalysisRecord(context, 'bin', identitySaved ? { summary: { bytes: result.bytes.length, crc32: crc(crc32(result.bytes)), baseAddressKnown: false } } : { error: '固件指纹校验或身份保存失败' }); setAssociationRevision(value => value + 1); } }
    catch (reason) { const message = reason instanceof Error ? reason.message : String(reason); setLoadError(message); setProgress(null); if (context) { saveBuildAnalysisRecord(context, 'bin', { error: message }); setAssociationRevision(value => value + 1); } }
    finally { await revokeLocalPath(selectionId).catch(() => undefined); }
  }, [recordIdentity]);
  useEffect(() => {
    const incoming = parseBuildArtifactRouteState(location.state);
    if (consumedIncoming.current || !incoming) return;
    consumedIncoming.current = true; void consumeSelection(incoming.selectionId, incoming.fileName || 'firmware.bin', routeStateContext(incoming));
    void navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [consumeSelection, location.pathname, location.search, location.state, navigate]);
  const choose = async (id: number, file?: File) => {
    if (!file) return; setLoadError('');
    if (file.size > MAX_BIN_BYTES) { setLoadError('固件文件超过 32 MiB 上限'); return; }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer()), current = segments.find(item => item.id === id), decoded = decodeFirmwareArtifact(file.name, bytes, parseAddress(current?.address ?? '0'));
      setArtifactWarnings(decoded.warnings);
      setSegments(rows => { let next = Math.max(0, ...rows.map(item => item.id)) + 1; return rows.flatMap(item => item.id !== id ? [item] : decoded.segments.map((segment, index) => ({ id: index ? next++ : id, name: segment.name, address: segment.address.toString(16).toUpperCase().padStart(8, '0'), bytes: segment.bytes, format: decoded.format }))); });
      await recordIdentity(file.name, bytes, decoded.format);
    }
    catch (reason) { setLoadError(reason instanceof Error ? reason.message : String(reason)); }
  };
  const chooseBatch = async (files: FileList | null) => {
    if (!files?.length) return;
    setLoadError(''); setArtifactWarnings([]);
    try {
      const selected = [...files];
      if (selected.reduce((sum, file) => sum + file.size, 0) > MAX_FIRMWARE_BATCH_BYTES) throw new Error('批量固件总大小超过 128 MiB 上限');
      const oversized = selected.filter(file => file.size > MAX_FIRMWARE_FILE_BYTES), accepted = selected.filter(file => file.size <= MAX_FIRMWARE_FILE_BYTES);
      const inputs = await Promise.all(accepted.map(async file => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()), binAddress: 0 })));
      const rows = inputs.length ? decodeFirmwareArtifacts(inputs) : [], good = rows.filter(row => row.artifact), bad = rows.filter(row => row.error);
      let nextId = Math.max(0, ...segments.map(item => item.id)) + 1;
      const additions = good.flatMap(row => row.artifact!.segments.map(segment => ({ id: nextId++, name: segment.name, address: segment.address.toString(16).toUpperCase().padStart(8, '0'), bytes: segment.bytes, format: row.artifact!.format })));
      if (additions.length) setSegments(current => [...current.filter(item => item.bytes), ...additions]);
      setArtifactWarnings([...good.flatMap(row => row.artifact!.warnings.map(warning => `${row.name}：${warning}`)), ...bad.map(row => `${row.name}：${row.error}`), ...oversized.map(file => `${file.name}：单个固件文件超过 64 MiB 上限`)]);
      if (!good.length) setLoadError('批量导入没有可用固件');
    } catch (reason) { setLoadError(reason instanceof Error ? reason.message : String(reason)); }
  };
  const add = () => {
    setSegments((current) => { const nextId = Math.max(0, ...current.map(item => item.id)) + 1; return [
      ...current, {
        id: nextId,
        name: `segment-${nextId}.bin`,
        address: "08000000",
        bytes: null,
      },
    ]; });
  };
  const remove = (id: number) =>
    setSegments((current) => current.filter((item) => item.id !== id));
  return (
    <>
      <BuildAnalysisAssociation context={associationContext} revision={associationRevision} />
      <div className="mb-3 flex items-center justify-between">
        <p className="text-xs text-gray-500">
          可混合导入 BIN、Intel HEX 与 Motorola SREC；自动保留真实地址段，所有数据仅在浏览器内处理。
        </p>
        <div className="flex gap-2"><label className="flex cursor-pointer items-center gap-1 rounded border border-blue-500/30 px-2 py-1 text-xs text-blue-300"><FileUp size={13} />批量导入<input aria-label="批量导入固件" type="file" multiple accept=".bin,.hex,.ihx,.srec,.s19,.s28,.s37,.mot,application/octet-stream,text/plain" className="hidden" onChange={event => { void chooseBatch(event.target.files); event.currentTarget.value = ''; }} /></label><button onClick={add} className="flex items-center gap-1 rounded border border-[#30363d] px-2 py-1 text-xs text-gray-300"><Plus size={13} />添加分段</button></div>
      </div>
      {importedBuild && <p className="mb-3 rounded border border-blue-500/20 bg-blue-500/5 px-3 py-2 text-xs text-blue-300">已导入构建 BIN；BIN 不包含加载地址，请确认首个分段的基地址。</p>}
      {progress !== null && progress < 100 && <p className="mb-3 text-xs text-blue-300">正在读取构建 BIN · {progress}%</p>}
      {loadError && <p className="mb-3 rounded border border-red-500/20 bg-red-500/5 px-3 py-2 text-xs text-red-300">{loadError}</p>}
      {identityNotice && <p className="mb-3 rounded border border-green-500/20 bg-green-500/5 px-3 py-2 text-xs text-green-300">{identityNotice}</p>}
      {identityError && <p role="alert" className="mb-3 rounded border border-yellow-500/20 bg-yellow-500/5 px-3 py-2 text-xs text-yellow-300">文件分析仍可继续，但固件身份未保存：{identityError}</p>}
      {artifactWarnings.length > 0 && <p className="mb-3 rounded border border-yellow-500/20 bg-yellow-500/5 px-3 py-2 text-xs text-yellow-300">{artifactWarnings.join('；')}</p>}
      <div className="mb-3 space-y-2">
        {segments.map((item) => (
          <div
            key={item.id}
            className="grid items-end gap-2 rounded border border-[#30363d] p-3 sm:grid-cols-[1fr_150px_130px_auto]"
          >
            <label className="text-[11px] text-gray-500">
              固件文件
              <label className="field mt-1 flex cursor-pointer items-center gap-2 text-xs">
                <FileUp size={13} />
                {item.bytes
                  ? `${item.name}（${item.bytes.length} B${item.format ? ` · ${item.format}` : ''}）`
                  : "选择 BIN / HEX / SREC"}
                <input
                  type="file"
                  accept=".bin,.hex,.ihx,.srec,.s19,.s28,.s37,.mot,application/octet-stream,text/plain"
                  className="hidden"
                  onChange={(event) => void choose(item.id, event.target.files?.[0])}
                />
              </label>
            </label>
            <label className="text-[11px] text-gray-500">
              基地址 HEX
              <input
                value={item.address}
                onChange={(event) =>
                  update(item.id, { address: event.target.value })
                }
                className="field mt-1 font-mono"
              />
            </label>
            <label className="text-[11px] text-gray-500">版本比较分组<select aria-label={`${item.name} 比较分组`} value={item.compareGroup ?? ''} onChange={event => update(item.id, { compareGroup: event.target.value ? event.target.value as 'baseline' | 'current' : undefined })} className="field mt-1"><option value="">不参与</option><option value="baseline">基线版本</option><option value="current">当前版本</option></select></label>
            <button
              onClick={() => remove(item.id)}
              title="删除分段"
              className="mb-2 text-gray-600 hover:text-red-400"
            >
              <Trash2 size={15} />
            </button>
          </div>
        ))}
      </div>
      <div className="mb-3 grid gap-2 sm:grid-cols-2">
        <label className="text-[11px] text-gray-500">
          重叠策略
          <select
            value={policy}
            onChange={(event) => setPolicy(event.target.value as OverlapPolicy)}
            className="field mt-1"
          >
            <option value="reject">不同数据冲突时拒绝</option>
            <option value="keep-first">保留先加入分段</option>
            <option value="keep-last">使用后加入分段</option>
          </select>
        </label>
        <label className="text-[11px] text-gray-500">
          空洞填充值 HEX
          <input
            value={fill}
            onChange={(event) => setFill(event.target.value)}
            className="field mt-1 font-mono"
          />
        </label>
      </div>
      {merge.error && (
        <p className="mb-3 text-xs text-red-400">{merge.error}</p>
      )}
      <FirmwarePartitionPanel segments={loaded.map((item) => ({ name: item.name, address: parseAddress(item.address), bytes: item.bytes }))} />
      {merge.value && (
        <div className="mb-4 space-y-2">
          <ToolResultRow
            label="合并范围"
            value={`0x${merge.value.baseAddress.toString(16).toUpperCase()}–0x${merge.value.endAddress.toString(16).toUpperCase()}`}
          />
          <ToolResultRow
            label="大小 / CRC32"
            value={`${merge.value.bytes.length} B / ${crc(merge.value.crc32)}`}
          />
          <ToolResultRow
            label="重叠字节"
            value={String(merge.value.overlaps.length)}
          />
          <ToolResultRow label="真实数据 / 填充" value={`${merge.value.dataBytes} B / ${merge.value.bytes.length - merge.value.dataBytes} B`} />
          <ToolResultRow label="地址空洞" value={`${merge.value.holes.length} 段${merge.value.holes.length ? ` / ${merge.value.holes.reduce((sum, item) => sum + item.bytes, 0)} B` : ''}`} />
          {merge.value.holes.length > 0 && <div className="max-h-32 overflow-auto rounded border border-[#30363d] p-2 font-mono text-[10px] text-yellow-300">{merge.value.holes.slice(0, 50).map(item => <div key={item.startAddress}>0x{item.startAddress.toString(16).toUpperCase()}–0x{item.endAddress.toString(16).toUpperCase()} · {item.bytes} B</div>)}</div>}
          <div className="flex flex-wrap gap-2"><button onClick={() => download(merge.value!.bytes)} className="flex items-center gap-2 rounded bg-blue-600 px-3 py-2 text-xs text-white"><Download size={13} />导出合并 BIN</button><button onClick={() => downloadManifest(buildFirmwareManifest(merge.value!, loaded.map(item => ({ name: item.name, address: parseAddress(item.address), bytes: item.bytes })), { fill: Number.parseInt(fill, 16), policy }))} className="flex items-center gap-2 rounded border border-[#30363d] px-3 py-2 text-xs text-gray-300"><Download size={13} />导出发布清单</button></div>
          <div className="rounded border border-[#30363d] p-3"><h3 className="mb-2 text-xs font-medium text-gray-300">裁剪、分割与格式转换</h3><div className="grid gap-2 sm:grid-cols-3"><label className="text-[10px] text-gray-500">起始地址 HEX<input aria-label="裁剪起始地址" value={cropStart} onChange={event => setCropStart(event.target.value)} placeholder={merge.value.baseAddress.toString(16).toUpperCase()} className="field mt-1 font-mono" /></label><label className="text-[10px] text-gray-500">结束地址 HEX（包含）<input aria-label="裁剪结束地址" value={cropEnd} onChange={event => setCropEnd(event.target.value)} placeholder={merge.value.endAddress.toString(16).toUpperCase()} className="field mt-1 font-mono" /></label><label className="text-[10px] text-gray-500">分割大小（字节）<input aria-label="固件分割大小" type="number" min="1" value={chunkSize} onChange={event => setChunkSize(event.target.value)} className="field mt-1" /></label></div>{processed.error && <p role="alert" className="mt-2 text-xs text-red-400">{processed.error}</p>}{processed.crop && <><p className="mt-2 text-[10px] text-gray-500">输出 0x{processed.crop.address.toString(16).toUpperCase()} · {processed.crop.bytes.length} B · {processed.chunks.length} 个分片</p><div className="mt-2 flex flex-wrap gap-2"><button onClick={() => downloadBrowserBytes(processed.crop!.bytes, 'firmware-cropped.bin')} className="rounded border border-[#30363d] px-2 py-1 text-[10px]">BIN</button><button onClick={() => downloadBrowserText(encodeIntelHex(processed.crop!), 'firmware-cropped.hex', 'text/plain;charset=utf-8')} className="rounded border border-[#30363d] px-2 py-1 text-[10px]">Intel HEX</button><button onClick={() => downloadBrowserText(encodeSrec(processed.crop!), 'firmware-cropped.srec', 'text/plain;charset=utf-8')} className="rounded border border-[#30363d] px-2 py-1 text-[10px]">SREC</button></div><div className="mt-2 max-h-32 overflow-auto">{processed.chunks.map(item => <button key={item.address} onClick={() => downloadBrowserBytes(item.bytes, item.name)} className="mr-2 mt-1 rounded border border-[#30363d] px-2 py-1 font-mono text-[9px] text-gray-400">{item.name} @0x{item.address.toString(16).toUpperCase()} · {item.bytes.length} B</button>)}</div></>}</div>
        </div>
      )}
      <div className="border-t border-[#30363d] py-3">
        <div className="mb-2 flex flex-wrap items-center gap-2"><div className="mr-auto"><p className="text-xs text-gray-300">完整发布镜像比较</p><p className="mt-1 text-[10px] text-gray-600">在上方把多个地址段分到“基线版本”和“当前版本”；地址空洞不当作固件字节，组内重叠会拒绝。</p></div>{releaseComparison.value && <button onClick={() => downloadBrowserText(`\uFEFF${firmwareSetComparisonCsv(releaseComparison.value!)}`, `firmware-release-diff-${Date.now()}.csv`, 'text/csv;charset=utf-8')} className="rounded border border-[#30363d] px-3 py-1.5 text-[10px] text-gray-400">导出整组差异 CSV</button>}</div>
        {releaseComparison.error && <p role="alert" className="text-xs text-red-300">{releaseComparison.error}</p>}
        {releaseComparison.value ? <div className="space-y-2"><div className="grid gap-2 sm:grid-cols-4"><ToolResultRow label="基线分段 / 数据" value={`${releaseComparison.value.baseline.segments.length} / ${releaseComparison.value.baseline.dataBytes} B`} /><ToolResultRow label="当前分段 / 数据" value={`${releaseComparison.value.current.segments.length} / ${releaseComparison.value.current.dataBytes} B`} /><ToolResultRow label="差异字节" value={String(releaseComparison.value.changedBytes)} /><ToolResultRow label="差异区间" value={`${releaseComparison.value.differenceRangeCount}${releaseComparison.value.evidenceTruncated ? '（证据已截断）' : ''}`} /></div><div className="max-h-40 overflow-auto rounded border border-[#30363d] p-2 font-mono text-[10px]">{releaseComparison.value.differences.slice(0, 100).map(item => <div key={`${item.kind}-${item.startAddress}`} className={item.kind === 'added' ? 'text-green-300' : item.kind === 'removed' ? 'text-red-300' : 'text-yellow-300'}>{item.kind.toUpperCase()} · 0x{item.startAddress.toString(16).toUpperCase()}–0x{item.endAddress.toString(16).toUpperCase()} · {item.changedBytes} B</div>)}</div></div> : <p className="text-[10px] text-gray-600">至少各选择一个已加载分段后生成整组比较；单分段快速比较仍保留在下方。</p>}
      </div>
      <div className="border-t border-[#30363d] pt-3">
        <p className="mb-2 text-xs text-gray-400">
          选择任意两个已导入分段进行地址感知比较
        </p>
        <div className="mb-3 grid grid-cols-2 gap-2">
          <select
            value={leftId}
            onChange={(event) => setLeftId(Number(event.target.value))}
            className="field"
          >
            {loaded.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          <select
            value={rightId}
            onChange={(event) => setRightId(Number(event.target.value))}
            className="field"
          >
            {loaded.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
        {comparison.error && (
          <p className="mb-3 text-xs text-red-400">{comparison.error}</p>
        )}
        {comparison.value && (
          <div className="space-y-2">
            <div className="flex justify-end gap-2"><button onClick={() => downloadBrowserText(`\uFEFF${firmwareComparisonCsv(comparison.value!)}`, `firmware-diff-${Date.now()}.csv`, 'text/csv;charset=utf-8')} className="rounded border border-[#30363d] px-2 py-1 text-[10px] text-gray-400">导出 CSV</button><button onClick={() => { const left = loaded.find(item => item.id === leftId)!, right = loaded.find(item => item.id === rightId)!; downloadBrowserText(firmwareComparisonMarkdown(comparison.value!, left.name, right.name), `firmware-diff-${Date.now()}.md`, 'text/markdown;charset=utf-8'); }} className="rounded border border-[#30363d] px-2 py-1 text-[10px] text-gray-400">导出 Markdown</button></div>
            <ToolResultRow
              label="差异字节"
              value={String(comparison.value.changedBytes)}
            />
            <ToolResultRow
              label="两侧 CRC32"
              value={`${crc(comparison.value.leftCrc32)} / ${crc(comparison.value.rightCrc32)}`}
            />
            {comparison.value.differences.slice(0, 50).map((item) => (
              <ToolResultRow
                key={item.startAddress}
                label="差异区间"
                value={`0x${item.startAddress.toString(16).toUpperCase()}–0x${item.endAddress.toString(16).toUpperCase()}（${item.changedBytes} B）`}
              />
            ))}
            {comparison.value.differences.length > 50 && (
              <p className="text-xs text-yellow-300">
                仅显示前 50 个差异区间，共{' '}
                {comparison.value.differences.length} 个。
              </p>
            )}
          </div>
        )}
      </div>
    </>
  );
}

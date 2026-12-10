import { useMemo, useState } from 'react';
import { Download, FileInput, Route, Trash2, Upload } from 'lucide-react';
import { downloadBrowserText } from '../../services/browserDownload';
import {
  DEBUG_RESULT_MAX_BYTES,
  DEBUG_ROUTES,
  DEBUG_TASK_MAX_BYTES,
  createDebugInstructions,
  createDebugTask,
  getDebugRoute,
  parseDebugResult,
  parseDebugTask,
  type DebugReferenceType,
  type DebugResult,
  type DebugRouteId,
  type DebugTask,
  type DebugTaskMode,
} from './debugRouting';
import {
  deleteDebugRoutingHistory,
  listDebugRoutingHistory,
  saveDebugResultHistory,
  saveDebugTaskHistory,
  type DebugRoutingHistoryEntry,
} from './debugRoutingStorage';

type Notice = { kind: 'success' | 'error'; message: string } | null;
const resultLabels = { verified: '已验证', partial: '部分完成', blocked: '受阻', not_executed: '未执行' } as const;
const referenceOptions: Array<{ type: DebugReferenceType; label: string }> = [
  { type: 'build-log', label: '构建日志' }, { type: 'runtime-log', label: '运行日志' }, { type: 'elf', label: 'ELF / AXF' },
  { type: 'map', label: 'MAP' }, { type: 'firmware', label: '固件' }, { type: 'svd', label: 'SVD' }, { type: 'waveform', label: '波形/抓包' }, { type: 'other', label: '其他证据' },
];

const readText = async (file: File, maxBytes: number) => {
  if (file.size > maxBytes) throw new Error(`文件超过 ${Math.floor(maxBytes / 1024)} KiB 上限`);
  return file.text();
};

export default function DebugRoutingTool() {
  const [routeId, setRouteId] = useState<DebugRouteId>('runtime.log-first');
  const [mode, setMode] = useState<DebugTaskMode>('quick');
  const [expected, setExpected] = useState('');
  const [actual, setActual] = useState('');
  const [reproduction, setReproduction] = useState('');
  const [projectId, setProjectId] = useState('');
  const [deviceId, setDeviceId] = useState('');
  const [firmwareVersion, setFirmwareVersion] = useState('');
  const [firmwareSha256, setFirmwareSha256] = useState('');
  const [referenceType, setReferenceType] = useState<DebugReferenceType>('runtime-log');
  const [referencePath, setReferencePath] = useState('');
  const [referenceSha256, setReferenceSha256] = useState('');
  const [allowConnect, setAllowConnect] = useState(false);
  const [allowHalt, setAllowHalt] = useState(false);
  const [task, setTask] = useState<DebugTask | null>(null);
  const [result, setResult] = useState<DebugResult | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [history, setHistory] = useState<Array<DebugRoutingHistoryEntry>>(() => listDebugRoutingHistory());
  const route = useMemo(() => getDebugRoute(routeId), [routeId]);

  const refreshHistory = () => setHistory(listDebugRoutingHistory());
  const selectHistory = (entry: DebugRoutingHistoryEntry) => { setTask(entry.task); setResult(entry.result ?? null); setRouteId(entry.task.routeId); setMode(entry.task.mode); setNotice(null); };

  const generate = () => {
    try {
      const next = createDebugTask({
        routeId, mode, expected, actual, reproduction, projectId, deviceId, firmwareVersion, firmwareSha256,
        references: referencePath.trim() || referenceSha256.trim() ? [{ id: 'primary-evidence', type: referenceType, label: referenceOptions.find(item => item.type === referenceType)?.label ?? '证据', path: referencePath, sha256: referenceSha256 }] : [],
        permissions: { connectProbe: allowConnect, haltTarget: allowHalt },
      });
      saveDebugTaskHistory(next); setTask(next); setResult(null); refreshHistory();
      setNotice({ kind: 'success', message: '调试任务已生成并保存在本机；路径只作为文本引用，未读取或上传。' });
    } catch (reason) { setNotice({ kind: 'error', message: reason instanceof Error ? reason.message : String(reason) }); }
  };

  const importTask = async (file: File) => {
    try { const next = parseDebugTask(await readText(file, DEBUG_TASK_MAX_BYTES)); saveDebugTaskHistory(next); setTask(next); setResult(null); setRouteId(next.routeId); setMode(next.mode); refreshHistory(); setNotice({ kind: 'success', message: '调试任务已导入；本机路径和硬件仍需在当前电脑重新确认。' }); }
    catch (reason) { setNotice({ kind: 'error', message: reason instanceof Error ? reason.message : String(reason) }); }
  };

  const importResult = async (file: File) => {
    try {
      const source = await readText(file, DEBUG_RESULT_MAX_BYTES);
      const taskId = (() => { try { const value = JSON.parse(source) as { taskId?: unknown }; return typeof value.taskId === 'string' ? value.taskId : ''; } catch { return ''; } })();
      const expectedTask = task?.taskId === taskId ? task : history.find(item => item.task.taskId === taskId)?.task;
      if (!expectedTask) throw new Error('找不到结果对应的任务，请先导入或生成任务 JSON');
      const next = parseDebugResult(source, expectedTask); saveDebugResultHistory(next); setTask(expectedTask); setResult(next); refreshHistory();
      setNotice({ kind: 'success', message: `已导入外部执行结果：${resultLabels[next.status]}。EmbedKit仅校验格式，不自动背书外部执行事实。` });
    } catch (reason) { setNotice({ kind: 'error', message: reason instanceof Error ? reason.message : String(reason) }); }
  };

  const remove = (taskId: string) => { deleteDebugRoutingHistory(taskId); if (task?.taskId === taskId) { setTask(null); setResult(null); } refreshHistory(); setNotice({ kind: 'success', message: '本机调试路由记录已删除；已导出的文件不受影响。' }); };

  return <div className="space-y-4 text-sm">
    <section className="rounded-lg border border-blue-500/20 bg-blue-500/5 p-4 text-xs text-blue-100">
      <div className="flex items-center gap-2 font-semibold"><Route size={15} />执行边界</div>
      <p className="mt-2 leading-5 text-gray-400">本工具只生成调试任务并校验外部结果，不安装、启动或调用 McuBuddy、编译器、串口和仿真器。GitHub Pages 可独立生成任务；真实操作由用户选择的本机 AI 或人工完成。</p>
    </section>

    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_300px]">
      <div className="space-y-4">
        <section className="rounded-lg border border-[#30363d] bg-[#0d1117] p-4">
          <h2 className="text-sm font-semibold text-white">1. 选择调试路由</h2>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {DEBUG_ROUTES.map(item => <button key={item.id} type="button" onClick={() => { setRouteId(item.id); setAllowConnect(item.defaultPermissions.connectProbe); setAllowHalt(item.defaultPermissions.haltTarget); }} className={`rounded-lg border p-3 text-left ${routeId === item.id ? 'border-blue-500/50 bg-blue-500/10' : 'border-[#30363d] hover:border-gray-600'}`}>
              <b className="text-xs text-gray-200">{item.label}</b><p className="mt-1 text-[10px] leading-4 text-gray-500">{item.appliesTo}</p>
            </button>)}
          </div>
          <div className="mt-3 rounded border border-[#30363d] p-3 text-[10px] leading-5 text-gray-500"><b className="text-gray-300">首选证据：</b>{route.firstEvidence}<br /><b className="text-gray-300">升级条件：</b>{route.escalation}</div>
        </section>

        <section className="rounded-lg border border-[#30363d] bg-[#0d1117] p-4">
          <h2 className="text-sm font-semibold text-white">2. 描述真实问题</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="text-[10px] text-gray-500">任务模式<select aria-label="任务模式" value={mode} onChange={event => setMode(event.target.value as DebugTaskMode)} className="field mt-1"><option value="quick">快速模式</option><option value="audit">审计模式</option></select></label>
            <label className="text-[10px] text-gray-500">工程 ID（可选）<input aria-label="工程 ID" value={projectId} maxLength={200} onChange={event => setProjectId(event.target.value)} className="field mt-1" /></label>
            <label className="text-[10px] text-gray-500 sm:col-span-2">预期行为<textarea aria-label="预期行为" value={expected} maxLength={4000} onChange={event => setExpected(event.target.value)} rows={2} className="field mt-1 resize-y" /></label>
            <label className="text-[10px] text-gray-500 sm:col-span-2">实际行为<textarea aria-label="实际行为" value={actual} maxLength={4000} onChange={event => setActual(event.target.value)} rows={2} className="field mt-1 resize-y" /></label>
            <label className="text-[10px] text-gray-500 sm:col-span-2">复现条件（可选）<textarea aria-label="复现条件" value={reproduction} maxLength={4000} onChange={event => setReproduction(event.target.value)} rows={2} className="field mt-1 resize-y" /></label>
            <label className="text-[10px] text-gray-500">设备 ID（可选）<input aria-label="设备 ID" value={deviceId} maxLength={200} onChange={event => setDeviceId(event.target.value)} className="field mt-1" /></label>
            <label className="text-[10px] text-gray-500">固件版本（可选）<input aria-label="固件版本" value={firmwareVersion} maxLength={200} onChange={event => setFirmwareVersion(event.target.value)} className="field mt-1" /></label>
            <label className="text-[10px] text-gray-500 sm:col-span-2">固件 SHA-256（可选）<input aria-label="固件 SHA-256" value={firmwareSha256} maxLength={71} onChange={event => setFirmwareSha256(event.target.value)} className="field mt-1 font-mono" /></label>
          </div>
        </section>

        <section className="rounded-lg border border-[#30363d] bg-[#0d1117] p-4">
          <h2 className="text-sm font-semibold text-white">3. 本机证据引用与权限</h2>
          <p className="mt-1 text-[10px] text-yellow-300">路径不会被网页读取或上传；换电脑后必须重新绑定。不要填写密钥或令牌。</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="text-[10px] text-gray-500">引用类型<select aria-label="引用类型" value={referenceType} onChange={event => setReferenceType(event.target.value as DebugReferenceType)} className="field mt-1">{referenceOptions.map(item => <option key={item.type} value={item.type}>{item.label}</option>)}</select></label>
            <label className="text-[10px] text-gray-500">本机路径（可选）<input aria-label="本机证据路径" value={referencePath} maxLength={2000} onChange={event => setReferencePath(event.target.value)} className="field mt-1" /></label>
            <label className="text-[10px] text-gray-500 sm:col-span-2">引用 SHA-256（可选）<input aria-label="引用 SHA-256" value={referenceSha256} maxLength={71} onChange={event => setReferenceSha256(event.target.value)} className="field mt-1 font-mono" /></label>
          </div>
          <div className="mt-3 flex flex-wrap gap-4 text-xs text-gray-400">
            <label><input type="checkbox" checked={allowConnect} onChange={event => setAllowConnect(event.target.checked)} className="mr-2" />允许连接探针</label>
            <label><input type="checkbox" checked={allowHalt} onChange={event => setAllowHalt(event.target.checked)} className="mr-2" />允许暂停目标</label>
            <span className="text-red-300">v1 始终禁止写内存、写寄存器和烧录</span>
          </div>
          <button type="button" onClick={generate} className="mt-4 rounded bg-blue-600 px-4 py-2 text-xs text-white hover:bg-blue-500">生成并保存任务</button>
        </section>

        {task && <section className="rounded-lg border border-green-500/20 bg-green-500/5 p-4">
          <div className="flex flex-wrap items-center gap-2"><h2 className="text-sm font-semibold text-green-200">任务 {task.taskId}</h2><span className="rounded bg-[#0d1117] px-2 py-1 text-[10px] text-gray-500">{getDebugRoute(task.routeId).label} · {task.mode}</span></div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => downloadBrowserText(JSON.stringify(task, null, 2), `${task.taskId}.json`, 'application/json;charset=utf-8')} className="rounded border border-[#30363d] px-3 py-2 text-xs text-gray-300"><Download size={13} className="mr-1 inline" />导出任务 JSON</button>
            <button type="button" onClick={() => downloadBrowserText(createDebugInstructions(task), `${task.taskId}-instructions.md`, 'text/markdown;charset=utf-8')} className="rounded border border-[#30363d] px-3 py-2 text-xs text-gray-300"><Download size={13} className="mr-1 inline" />导出 AI 指令</button>
          </div>
        </section>}

        {result && <section className="rounded-lg border border-purple-500/20 bg-purple-500/5 p-4">
          <h2 className="text-sm font-semibold text-purple-200">外部结果：{resultLabels[result.status]}</h2>
          <p className="mt-1 text-[10px] text-gray-500">执行来源：{result.execution.executor}{result.execution.aiClient ? ` · ${result.execution.aiClient}` : ''}；设备身份 {result.identity.deviceConfirmed ? '已确认' : '未确认'}，固件身份 {result.identity.firmwareConfirmed ? '已确认' : '未确认'}。</p>
          <div className="mt-3 grid gap-3 md:grid-cols-3">
            <ResultGroup title="已验证事实" items={result.verifiedFacts.map(item => item.statement)} empty="没有导入已验证事实" />
            <ResultGroup title="基于证据的推断" items={result.inferences.map(item => item.statement)} empty="没有导入推断" />
            <ResultGroup title="未知项" items={result.unknowns.map(item => item.statement)} empty="没有导入未知项" />
          </div>
          <p className="mt-3 text-[10px] text-yellow-300">清理：{result.cleanup.attempted ? '已尝试' : '未执行'}；探针释放：{String(result.cleanup.probeReleased)}；目标最终状态：{result.cleanup.targetFinalState}</p>
          <button type="button" onClick={() => downloadBrowserText(JSON.stringify(result, null, 2), `${result.taskId}-result.json`, 'application/json;charset=utf-8')} className="mt-3 rounded border border-[#30363d] px-3 py-2 text-xs text-gray-300"><Download size={13} className="mr-1 inline" />导出结果 JSON</button>
        </section>}
      </div>

      <aside className="space-y-4">
        <section className="rounded-lg border border-[#30363d] bg-[#0d1117] p-4">
          <h2 className="text-xs font-semibold text-white">导入与换机恢复</h2>
          <p className="mt-2 text-[10px] leading-4 text-gray-500">任务和结果采用版本化JSON显式迁移；本机路径、探针和工具状态不会自动恢复。</p>
          <label className="mt-3 flex cursor-pointer items-center gap-2 rounded border border-[#30363d] px-3 py-2 text-xs text-gray-300"><Upload size={13} />导入任务 JSON<input type="file" accept=".json,application/json" className="hidden" onChange={event => { const file = event.target.files?.[0]; if (file) void importTask(file); event.target.value = ''; }} /></label>
          <label className="mt-2 flex cursor-pointer items-center gap-2 rounded border border-[#30363d] px-3 py-2 text-xs text-gray-300"><FileInput size={13} />导入结果 JSON<input aria-label="导入调试结果 JSON" type="file" accept=".json,application/json" className="hidden" onChange={event => { const file = event.target.files?.[0]; if (file) void importResult(file); event.target.value = ''; }} /></label>
        </section>
        <section className="rounded-lg border border-[#30363d] bg-[#0d1117] p-4">
          <h2 className="text-xs font-semibold text-white">本机历史 <span className="text-gray-600">{history.length}/50</span></h2>
          <div className="mt-3 max-h-[480px] space-y-2 overflow-y-auto scrollbar-thin">
            {history.length === 0 && <p className="text-[10px] text-gray-600">暂无记录。历史不进入默认工作区备份，请显式导出任务和结果。</p>}
            {history.map(entry => <div key={entry.task.taskId} className={`rounded border p-2 ${task?.taskId === entry.task.taskId ? 'border-blue-500/40' : 'border-[#30363d]'}`}>
              <button type="button" onClick={() => selectHistory(entry)} className="w-full text-left"><b className="block truncate text-[10px] text-gray-300">{entry.task.taskId}</b><span className="text-[9px] text-gray-600">{getDebugRoute(entry.task.routeId).label}{entry.result ? ` · ${resultLabels[entry.result.status]}` : ' · 待执行'}</span></button>
              <button type="button" aria-label={`删除 ${entry.task.taskId}`} onClick={() => remove(entry.task.taskId)} className="mt-2 text-red-400/70 hover:text-red-300"><Trash2 size={12} /></button>
            </div>)}
          </div>
        </section>
      </aside>
    </div>
    {notice && <p role="status" className={`rounded border px-3 py-2 text-xs ${notice.kind === 'error' ? 'border-red-500/20 bg-red-500/5 text-red-300' : 'border-green-500/20 bg-green-500/5 text-green-300'}`}>{notice.message}</p>}
  </div>;
}

function ResultGroup({ title, items, empty }: { title: string; items: Array<string>; empty: string }) {
  return <div className="rounded border border-[#30363d] bg-[#0d1117] p-3"><h3 className="text-[10px] font-semibold text-gray-300">{title}</h3>{items.length ? <ul className="mt-2 space-y-1 text-[10px] leading-4 text-gray-500">{items.map((item, index) => <li key={`${index}-${item}`}>• {item}</li>)}</ul> : <p className="mt-2 text-[10px] text-gray-700">{empty}</p>}</div>;
}

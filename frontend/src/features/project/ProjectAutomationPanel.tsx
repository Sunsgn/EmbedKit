import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ArrowDown, ArrowUp, CheckCircle2, Clock3, Download, Loader2, Play, RefreshCw, Trash2 } from 'lucide-react';
import type { EngineeringProject } from '../../types/product';
import type { ProjectLocalBinding } from '../../services/projectLocalBindings';
import { createProjectInspectionTask, deleteProjectInspectionTask, listProjectInspectionRuns, listProjectInspectionTasks, runProjectInspectionTask, updateProjectInspectionTask, type ProjectInspectionRun, type ProjectInspectionSchedule, type ProjectInspectionTask } from '../../services/projectInspections';
import { downloadBrowserText } from '../../services/browserDownload';

const scheduleValue = (schedule: ProjectInspectionSchedule) => schedule.kind === 'manual' ? 'manual' : schedule.intervalMinutes === 1440 ? 'daily' : 'weekly';
const scheduleFrom = (value: string): ProjectInspectionSchedule => value === 'daily' ? { kind: 'interval', intervalMinutes: 1440 } : value === 'weekly' ? { kind: 'interval', intervalMinutes: 10080 } : { kind: 'manual' };
const stateLabel: Record<ProjectInspectionRun['state'], string> = { running: '运行中', passed: '发现变化', unchanged: '无变化', failed: '失败', interrupted: '被 Agent 重启中断' };

export default function ProjectAutomationPanel({ project, binding, supported }: { project: EngineeringProject; binding: ProjectLocalBinding | null; supported: boolean }) {
  const [tasks, setTasks] = useState<Array<ProjectInspectionTask>>(Array()), [runs, setRuns] = useState<Record<string, ProjectInspectionRun>>({});
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(''), [error, setError] = useState('');
  const load = useCallback(async () => {
    if (!supported) { setLoading(false); return; }
    try {
      const next = await listProjectInspectionTasks(project.id); setTasks(next);
      const histories = await Promise.all(next.map(async task => [task.id, await listProjectInspectionRuns(task.id)] as const));
      setRuns(Object.fromEntries(histories.map(([id, items]) => [id, items[0]]).filter((entry): entry is [string, ProjectInspectionRun] => Boolean(entry[1])))); setError('');
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setLoading(false); }
  }, [project.id, supported]);
  // oxlint-disable-next-line react/set-state-in-effect -- the effect synchronizes the selected project with persistent Local Agent task state.
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!supported) return;
    const timer = window.setInterval(() => void load(), Object.values(runs).some(run => run.state === 'running') ? 1000 : 15_000); return () => window.clearInterval(timer);
  }, [load, runs, supported]);
  const create = async () => {
    if (!binding?.bindingId) { setError('当前工程没有持久目录授权，请先重新定位并扫描工程'); return; }
    setBusy('create'); try { await createProjectInspectionTask({ projectId: project.id, bindingId: binding.bindingId, name: '工程健康巡检', enabled: true, scanMode: 'standard', schedule: { kind: 'manual' } }); await load(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } finally { setBusy(''); }
  };
  const update = async (task: ProjectInspectionTask, patch: Parameters<typeof updateProjectInspectionTask>[1]) => { setBusy(task.id); try { await updateProjectInspectionTask(task.id, patch); await load(); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } finally { setBusy(''); } };
  const run = async (task: ProjectInspectionTask) => { setBusy(task.id); try { await runProjectInspectionTask(task.id); await load(); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } finally { setBusy(''); } };
  const move = async (task: ProjectInspectionTask, workflowPosition: number) => { setBusy(task.id); try { await updateProjectInspectionTask(task.id, { workflowPosition }); await load(); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } finally { setBusy(''); } };
  const runWorkflow = async () => {
    const enabled = tasks.filter(task => task.enabled);
    if (!enabled.length) { setError('没有已启用的巡检任务可执行'); return; }
    let workflowError = '';
    setBusy('workflow'); setError('');
    try {
      for (const task of enabled) {
        const result = await runProjectInspectionTask(task.id);
        await load();
        if (result.state === 'failed' || result.state === 'interrupted') {
          workflowError = `流程已在“${task.name}”停止：${result.error?.message ?? stateLabel[result.state]}`;
          break;
        }
      }
    } catch (reason) { workflowError = reason instanceof Error ? reason.message : String(reason); }
    finally { setBusy(''); await load(); if (workflowError) setError(workflowError); }
  };
  const remove = async (task: ProjectInspectionTask) => { if (!window.confirm(`删除巡检任务“${task.name}”？历史运行证据仍保留在 Local Agent。`)) return; setBusy(task.id); try { await deleteProjectInspectionTask(task.id); await load(); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } finally { setBusy(''); } };
  const exportEvidence = async () => { try { const histories = await Promise.all(tasks.map(async task => ({ taskId: task.id, runs: await listProjectInspectionRuns(task.id) }))); downloadBrowserText(JSON.stringify({ schema: 'embedkit.project-inspections', version: 1, exportedAt: new Date().toISOString(), project: { id: project.id, name: project.name }, tasks, histories }, null, 2), `project-inspections-${Date.now()}.json`, 'application/json;charset=utf-8'); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } };

  if (!supported) return <div className="flex h-full items-center justify-center p-8 text-center"><div><AlertTriangle className="mx-auto text-yellow-400" /><h3 className="mt-3 text-sm font-semibold">当前 Local Agent 不支持工程巡检</h3><p className="mt-2 text-xs text-gray-500">请更新本地助手；工程档案、AI 对话和纯浏览器工具不受影响。</p></div></div>;
  if (loading) return <div className="flex h-full items-center justify-center gap-2 text-xs text-blue-300"><Loader2 size={14} className="animate-spin" />正在读取本机巡检任务…</div>;
  return <div className="h-full space-y-4 overflow-y-auto p-4 scrollbar-thin">
    <section className="flex flex-wrap items-start gap-3 rounded-xl border border-blue-500/20 bg-blue-500/[0.04] p-4"><Clock3 className="text-blue-400" size={19} /><div className="min-w-0 flex-1"><h2 className="text-sm font-semibold">工程健康巡检</h2><p className="mt-1 text-[10px] leading-5 text-gray-500">Local Agent 在页面关闭后仍可按期扫描；同一工程中同时到期的任务按页面顺序串行执行，前一项成功后才执行下一项，失败时停止并保存未执行证据。当前只采集目录清单、源码指纹、产物元数据和扫描边界，不修改源码，也不上传工程。</p></div><button onClick={() => void load()} aria-label="刷新巡检任务" className="rounded border border-[#30363d] p-2 text-gray-400"><RefreshCw size={13} /></button><button onClick={() => void runWorkflow()} disabled={Boolean(busy) || !tasks.some(task => task.enabled)} className="flex items-center gap-1 rounded border border-green-500/30 px-3 py-2 text-xs text-green-300 disabled:opacity-40">{busy === 'workflow' ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}运行流程</button><button onClick={() => void create()} disabled={busy === 'create' || !binding?.bindingId} className="rounded bg-blue-600 px-3 py-2 text-xs text-white disabled:opacity-40">新建巡检</button></section>
    <div className="flex flex-wrap items-center gap-2 rounded border border-[#30363d] bg-[#111820] px-3 py-2 text-[10px] text-gray-500"><span className="min-w-0 flex-1">变化指纹依据：相对路径、文件大小和修改时间；用于快速发现目录变化，不作为源码内容哈希或构建复现证明。</span><button onClick={() => void exportEvidence()} disabled={!tasks.length} className="flex items-center gap-1 rounded border border-[#30363d] px-2 py-1 text-gray-300 disabled:opacity-40"><Download size={11} />导出全部 JSON 证据</button></div>
    {error && <p role="alert" className="rounded border border-red-500/20 bg-red-500/5 p-3 text-xs text-red-300">{error}</p>}
    {!binding?.bindingId && <p className="rounded border border-yellow-500/20 bg-yellow-500/5 p-3 text-xs text-yellow-300">当前工程未建立可恢复的目录授权。请先通过工程菜单重新定位并扫描。</p>}
    <div className="space-y-3">{tasks.map((task, index) => { const latest = runs[task.id], running = latest?.state === 'running' || busy === task.id || busy === 'workflow'; return <article key={task.id} className="rounded-xl border border-[#30363d] bg-[#111820] p-4"><div className="flex flex-wrap items-start gap-3"><span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-500/10 text-[10px] text-blue-300">{index + 1}</span><div className="flex flex-col gap-1"><button aria-label={`上移 ${task.name}`} title="上移" onClick={() => void move(task, index - 1)} disabled={running || index === 0} className="rounded border border-[#30363d] p-1 text-gray-400 disabled:opacity-20"><ArrowUp size={11} /></button><button aria-label={`下移 ${task.name}`} title="下移" onClick={() => void move(task, index + 1)} disabled={running || index === tasks.length - 1} className="rounded border border-[#30363d] p-1 text-gray-400 disabled:opacity-20"><ArrowDown size={11} /></button></div><div className="min-w-0 flex-1"><div className="flex items-center gap-2"><b className="text-sm">{task.name}</b><span className={`rounded px-2 py-0.5 text-[9px] ${task.enabled ? 'bg-green-500/10 text-green-300' : 'bg-gray-500/10 text-gray-500'}`}>{task.enabled ? '已启用' : '已暂停'}</span></div><p className="mt-1 text-[10px] text-gray-600">流程第 {index + 1} 步 · {task.nextRunAt ? `下次运行 ${new Date(task.nextRunAt).toLocaleString()}` : '仅手动运行'}{task.lastFingerprint ? ` · 指纹 ${task.lastFingerprint.slice(0, 12)}…` : ''}</p></div><button onClick={() => void run(task)} disabled={running} className="flex items-center gap-1 rounded border border-green-500/30 px-3 py-1.5 text-[10px] text-green-300 disabled:opacity-40">{running && busy !== 'workflow' ? <Loader2 size={11} className="animate-spin" /> : <Play size={11} />}立即巡检</button><button aria-label={`删除 ${task.name}`} onClick={() => void remove(task)} disabled={running} className="rounded p-2 text-red-400 disabled:opacity-40"><Trash2 size={13} /></button></div><div className="mt-3 grid gap-2 sm:grid-cols-3"><label className="text-[10px] text-gray-500">运行条件<select value={scheduleValue(task.schedule)} disabled={running} onChange={event => void update(task, { schedule: scheduleFrom(event.target.value) })} className="field mt-1"><option value="manual">仅手动</option><option value="daily">每天一次</option><option value="weekly">每周一次</option></select></label><label className="text-[10px] text-gray-500">扫描范围<select value={task.scanMode} disabled={running} onChange={event => void update(task, { scanMode: event.target.value as 'standard' | 'extended' })} className="field mt-1"><option value="standard">标准：5000 文件 / 12 层</option><option value="extended">扩大：50000 文件 / 32 层</option></select></label><label className="flex items-center gap-2 self-end rounded border border-[#30363d] px-3 py-2 text-xs text-gray-400"><input type="checkbox" checked={task.enabled} disabled={running} onChange={event => void update(task, { enabled: event.target.checked })} />允许定时运行</label></div>{latest && <section className={`mt-3 rounded border p-3 text-xs ${latest.state === 'failed' || latest.state === 'interrupted' ? 'border-red-500/20 bg-red-500/5' : 'border-[#30363d] bg-[#0d1117]'}`}><div className="flex items-center gap-2">{latest.state === 'passed' || latest.state === 'unchanged' ? <CheckCircle2 size={13} className="text-green-400" /> : latest.state === 'running' ? <Loader2 size={13} className="animate-spin text-blue-400" /> : <AlertTriangle size={13} className="text-red-400" />}<b>{latest.error?.code === 'PROJECT_INSPECTION_PREVIOUS_TASK_FAILED' ? '前置失败，未执行' : stateLabel[latest.state]}</b><span className="ml-auto text-[9px] text-gray-600">{new Date(latest.startedAt).toLocaleString()}</span></div>{latest.report && <div className="mt-2 grid gap-1 text-[10px] text-gray-500 sm:grid-cols-3"><span>文件 {latest.report.fileCount}</span><span>源码 {latest.report.sourceFileCount}</span><span>配置 {latest.report.configFileCount}</span><span>产物 {latest.report.artifactCount}</span><span>耗时 {latest.report.durationMs} ms</span><span>{latest.report.truncated ? `范围不完整 · 未扫描目录 ${latest.report.unscannedDirectoryCount}` : '扫描范围完整'}</span></div>}{latest.report?.warnings.length ? <p className="mt-2 text-[10px] text-yellow-300">{latest.report.warnings.join('；')}</p> : null}{latest.error && <p className="mt-2 text-[10px] text-red-300">{latest.error.code}：{latest.error.message}</p>}</section>}</article>; })}{!tasks.length && <div className="rounded-xl border border-dashed border-[#30363d] py-16 text-center text-sm text-gray-600">尚未配置巡检任务。新建后可先手动运行，确认结果再开启每日或每周调度。</div>}</div>
  </div>;
}

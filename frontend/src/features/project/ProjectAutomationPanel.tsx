import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowDown, ArrowUp, CheckCircle2, Clock3, Download, Loader2, Pause, Play, RefreshCw, Square, Trash2 } from 'lucide-react';
import type { EngineeringProject } from '../../types/product';
import type { ProjectLocalBinding } from '../../services/projectLocalBindings';
import { cancelProjectInspectionWorkflow, controlProjectInspectionWorkflow, createProjectInspectionTask, deleteProjectInspectionTask, getProjectInspectionWorkflowStatus, listProjectInspectionRuns, listProjectInspectionTasks, runProjectInspectionTask, runProjectInspectionWorkflow, updateProjectInspectionTask, type ProjectInspectionRun, type ProjectInspectionSchedule, type ProjectInspectionTask, type ProjectInspectionWorkflowAction, type ProjectInspectionWorkflowStatus } from '../../services/projectInspections';
import { AI_CLI_PROMPT_MAX_CHARS, listAiCliTools, type AiCliTool } from '../../services/aiCli';
import { downloadBrowserText } from '../../services/browserDownload';
import { inspectionRunDuration } from './projectInspectionDuration';

const intervalSchedule = (value: string): ProjectInspectionSchedule => value === 'daily' ? { kind: 'interval', intervalMinutes: 1440 } : value === 'weekly' ? { kind: 'interval', intervalMinutes: 10080 } : { kind: 'manual' };
const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function InspectionScheduleEditor({ schedule, disabled, onSave }: { schedule: ProjectInspectionSchedule; disabled: boolean; onSave: (value: ProjectInspectionSchedule) => void }) {
  const [mode, setMode] = useState(schedule.kind === 'calendar' ? schedule.frequency : schedule.kind);
  const [time, setTime] = useState(schedule.kind === 'calendar' ? schedule.time : '09:00');
  const [weekday, setWeekday] = useState(schedule.kind === 'calendar' && schedule.frequency === 'weekly' ? schedule.weekday : 1);
  const calendar = mode === 'daily' || mode === 'weekly';
  const next: ProjectInspectionSchedule = mode === 'weekly' ? { kind: 'calendar', frequency: 'weekly', time, weekday }
    : mode === 'daily' ? { kind: 'calendar', frequency: 'daily', time }
      : mode === 'interval' ? schedule : { kind: 'manual' };
  return <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); onSave(next); }}>
    <label className="text-[10px] text-gray-500">运行条件<select value={mode} disabled={disabled} onChange={event => setMode(event.target.value as typeof mode)} className="field mt-1">
      <option value="manual">仅手动</option><option value="daily">每天定时</option><option value="weekly">每周定时</option>
      {schedule.kind === 'interval' && <option value="interval">每 {schedule.intervalMinutes} 分钟（原设置）</option>}
    </select></label>
    {mode === 'weekly' && <label className="text-[10px] text-gray-500">执行星期<select value={weekday} disabled={disabled} onChange={event => setWeekday(Number(event.target.value))} className="field mt-1">{weekdays.map((day, index) => <option value={index} key={day}>{day}</option>)}</select></label>}
    {calendar && <label className="text-[10px] text-gray-500">执行时间（Agent 本机时间）<input type="time" required value={time} disabled={disabled} onChange={event => setTime(event.target.value)} className="field mt-1" /></label>}
    <button type="submit" disabled={disabled || (calendar && !time) || JSON.stringify(schedule) === JSON.stringify(next)} className="rounded border border-blue-500/30 px-3 py-2 text-xs text-blue-300 disabled:opacity-40">保存运行条件</button>
  </form>;
}
const stateLabel: Record<ProjectInspectionRun['state'], string> = { running: '运行中', passed: '已完成', unchanged: '无变化', failed: '失败', interrupted: '被 Agent 重启中断' };

export default function ProjectAutomationPanel({ project, binding, supported, workflowControlSupported = false, calendarSupported = false }: { project: EngineeringProject; binding: ProjectLocalBinding | null; supported: boolean; workflowControlSupported?: boolean; calendarSupported?: boolean }) {
  const [tasks, setTasks] = useState<Array<ProjectInspectionTask>>(Array()), [runs, setRuns] = useState<Record<string, ProjectInspectionRun>>({});
  const [runCounts, setRunCounts] = useState<Record<string, number>>({});
  const [tools, setTools] = useState<Array<AiCliTool>>(Array()), [loading, setLoading] = useState(true), [busy, setBusy] = useState(''), [error, setError] = useState('');
  const [draftName, setDraftName] = useState(''), [draftPrompt, setDraftPrompt] = useState(''), [draftToolId, setDraftToolId] = useState('');
  const [workflow, setWorkflow] = useState<ProjectInspectionWorkflowStatus>();
  const [controlBusy, setControlBusy] = useState(false), [controlError, setControlError] = useState('');
  const [clock, setClock] = useState(() => Date.now());
  const workflowRevision = useRef(0);
  const loadSequence = useRef(0);
  const mounted = useRef(false);
  const activeWorkflow = Boolean(workflow && workflow.state !== 'idle');
  const taskRunning = Object.values(runs).some(run => run.state === 'running');
  const workflowRunning = busy === 'workflow' || activeWorkflow || taskRunning;
  useEffect(() => {
    if (!taskRunning) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [taskRunning]);

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    const currentLoad = () => mounted.current && loadSequence.current === sequence;
    if (!supported) { setLoading(false); return; }
    try {
      const revision = workflowRevision.current;
      const [next, status] = await Promise.all([listProjectInspectionTasks(project.id), workflowControlSupported ? getProjectInspectionWorkflowStatus(project.id) : undefined]);
      if (!currentLoad()) return;
      if (revision === workflowRevision.current) setWorkflow(status);
      setTasks(next);
      const histories = await Promise.all(next.map(async task => [task.id, (await listProjectInspectionRuns(task.id)) || Array<ProjectInspectionRun>()] as const));
      if (!currentLoad()) return;
      setRuns(Object.fromEntries(histories.map(([id, items]) => [id, items[0]]).filter((entry): entry is [string, ProjectInspectionRun] => Boolean(entry[1])))); setRunCounts(Object.fromEntries(histories.map(([id, items]) => [id, items.length]))); setError('');
    } catch (reason) { if (currentLoad()) setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { if (currentLoad()) setLoading(false); }
  }, [project.id, supported, workflowControlSupported]);
  useEffect(() => {
    mounted.current = true;
    // oxlint-disable-next-line react/set-state-in-effect -- synchronize the selected project with persistent Agent state.
    void load();
    return () => { mounted.current = false; loadSequence.current += 1; };
  }, [load]);
  useEffect(() => { if (supported) void listAiCliTools().then(result => { const available = result.tools.filter(tool => tool.available); setTools(available); setDraftToolId(current => current || available[0]?.id || ''); }).catch(reason => setError(reason instanceof Error ? reason.message : String(reason))); }, [supported]);
  useEffect(() => {
    if (!supported) return;
    let stopped = false;
    let timer: number;
    const interval = workflowRunning ? 1000 : 15_000;
    const poll = async () => { await load(); if (!stopped) timer = window.setTimeout(poll, interval); };
    timer = window.setTimeout(poll, interval);
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [load, supported, workflowRunning]);

  const create = async () => {
    if (!binding?.bindingId) { setError('当前工程没有持久目录授权，请先重新定位并扫描工程'); return; }
    if (!draftName.trim() || !draftPrompt.trim() || !draftToolId) { setError('请填写 AI 任务名称、任务内容并选择可用的 AI CLI'); return; }
    setBusy('create');
    try { await createProjectInspectionTask({ projectId: project.id, bindingId: binding.bindingId, name: draftName.trim(), enabled: true, executor: 'ai', toolId: draftToolId, prompt: draftPrompt.trim(), accessMode: 'workspace-write', idleTimeoutMs: 1_800_000, scanMode: 'standard', schedule: { kind: 'manual' } }); setDraftName(''); setDraftPrompt(''); await load(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } finally { setBusy(''); }
  };
  const update = async (task: ProjectInspectionTask, patch: Parameters<typeof updateProjectInspectionTask>[1]) => { setBusy(task.id); try { await updateProjectInspectionTask(task.id, patch); await load(); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } finally { setBusy(''); } };
  const run = async (task: ProjectInspectionTask) => { setBusy(task.id); try { await runProjectInspectionTask(task.id); await load(); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } finally { setBusy(''); } };
  const move = async (task: ProjectInspectionTask, workflowPosition: number) => { setBusy(task.id); try { await updateProjectInspectionTask(task.id, { workflowPosition }); await load(); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } finally { setBusy(''); } };
  const runWorkflow = async () => {
    if (!tasks.some(task => task.enabled)) { setError('没有已启用的 AI 巡检任务可执行'); return; }
    let workflowError = '';
    setBusy('workflow'); setError(''); setControlError('');
    try { const result = await runProjectInspectionWorkflow(project.id); if (result.state === 'failed') { const failed = result.runs.find(item => item.state === 'failed' && item.error?.code !== 'PROJECT_INSPECTION_PREVIOUS_TASK_FAILED'); workflowError = `AI 流程已在“${failed?.taskName ?? '未知任务'}”停止：${failed?.error?.message ?? '执行失败'}`; } }
    catch (reason) { workflowError = reason instanceof Error ? reason.message : String(reason); } finally { setBusy(''); await load(); if (workflowError) setError(workflowError); }
  };
  const remove = async (task: ProjectInspectionTask) => { if (!window.confirm(`删除巡检任务“${task.name}”？历史运行证据仍保留在 Local Agent。`)) return; setBusy(task.id); try { await deleteProjectInspectionTask(task.id); await load(); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } finally { setBusy(''); } };
  const controlWorkflow = async (action: ProjectInspectionWorkflowAction | 'stop') => {
    setControlBusy(true); setControlError('');
    try {
      if (action === 'stop') {
        const result = await cancelProjectInspectionWorkflow(project.id);
        if (!mounted.current) return;
        if (!result.cancelled) setControlError('当前没有可停止的 AI 巡检任务');
        await load();
      } else {
        const status = await controlProjectInspectionWorkflow(project.id, action);
        if (!mounted.current) return;
        workflowRevision.current += 1;
        setWorkflow(status);
      }
    } catch (reason) { if (mounted.current) setControlError(reason instanceof Error ? reason.message : String(reason)); }
    finally { if (mounted.current) setControlBusy(false); }
  };
  const exportEvidence = async () => { try { const histories = await Promise.all(tasks.map(async task => ({ taskId: task.id, runs: await listProjectInspectionRuns(task.id) }))); downloadBrowserText(JSON.stringify({ schema: 'embedkit.project-inspections', version: 1, exportedAt: new Date().toISOString(), project: { id: project.id, name: project.name }, tasks, histories }, null, 2), `project-inspections-${Date.now()}.json`, 'application/json;charset=utf-8'); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } };
  const runCount = Object.values(runCounts).reduce((total, count) => total + count, 0);

  if (!supported) return <div className="flex h-full items-center justify-center p-8 text-center"><div><AlertTriangle className="mx-auto text-yellow-400" /><h3 className="mt-3 text-sm font-semibold">当前 Local Agent 不支持工程巡检</h3><p className="mt-2 text-xs text-gray-500">请更新本地助手；工程档案、AI 对话和纯浏览器工具不受影响。</p></div></div>;
  if (loading) return <div className="flex h-full items-center justify-center gap-2 text-xs text-blue-300"><Loader2 size={14} className="animate-spin" />正在读取本机巡检任务…</div>;
  return <div className="h-full space-y-4 overflow-y-auto p-4 scrollbar-thin">
    <section className="flex flex-wrap items-start gap-3 rounded-xl border border-blue-500/20 bg-blue-500/[0.04] p-4">
      <Clock3 className="text-blue-400" size={19} />
      <div className="min-w-0 flex-1">
        <p className="mb-1 text-[10px] text-blue-300">自动巡检已执行 {runCount} 次</p>
        <h2 className="text-sm font-semibold">AI 自动巡检流程</h2>
        {workflow && workflow.state !== 'idle' && <p role="status" className="mt-1 text-xs text-blue-300">
          {{ running: '运行中', pausing: '等待当前任务结束后暂停', paused: '已暂停', stopping: '正在停止' }[workflow.state]}
          {workflow.currentTaskName ? ` · ${workflow.currentTaskName}` : ''} · 已处理 {workflow.completed}/{workflow.total}
        </p>}
        {workflowRunning && !workflowControlSupported && <p className="mt-1 text-xs text-yellow-300">更新并重启 Local Agent 后可暂停和继续流程。</p>}
      </div>
      <button onClick={() => void load()} aria-label="刷新巡检任务" className="rounded border border-[#30363d] p-2 text-gray-400"><RefreshCw size={13} /></button>
      {workflow?.state === 'running' && <button onClick={() => void controlWorkflow('pause')} disabled={controlBusy} className="flex items-center gap-1 rounded border border-yellow-500/30 px-3 py-2 text-xs text-yellow-300 disabled:opacity-40"><Pause size={12} />暂停流程</button>}
      {(workflow?.state === 'pausing' || workflow?.state === 'paused') && <button onClick={() => void controlWorkflow('resume')} disabled={controlBusy} className="flex items-center gap-1 rounded border border-green-500/30 px-3 py-2 text-xs text-green-300 disabled:opacity-40"><Play size={12} />继续流程</button>}
      {workflowRunning && <button onClick={() => void controlWorkflow('stop')} disabled={controlBusy || workflow?.state === 'stopping'} className="flex items-center gap-1 rounded border border-red-500/30 px-3 py-2 text-xs text-red-300 disabled:opacity-40"><Square size={11} />停止流程</button>}
      <button onClick={() => void runWorkflow()} disabled={Boolean(busy) || workflowRunning || !tasks.some(task => task.enabled)} className="flex items-center gap-1 rounded border border-green-500/30 px-3 py-2 text-xs text-green-300 disabled:opacity-40">{workflowRunning && workflow?.state !== 'paused' ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}启动 AI 流程</button>
    </section>
    {controlError && <p role="alert" className="rounded border border-red-500/20 bg-red-500/5 p-3 text-xs text-red-300">{controlError}</p>}
    <section className="grid gap-2 rounded-xl border border-[#30363d] bg-[#111820] p-4 md:grid-cols-2"><label className="text-[10px] text-gray-500">任务名称<input aria-label="AI 巡检任务名称" value={draftName} maxLength={200} onChange={event => setDraftName(event.target.value)} placeholder="例如：分析构建失败并修复" className="field mt-1" /></label><label className="text-[10px] text-gray-500">AI CLI<select aria-label="AI 巡检工具" value={draftToolId} onChange={event => setDraftToolId(event.target.value)} className="field mt-1"><option value="">选择可用工具</option>{tools.map(tool => <option key={tool.id} value={tool.id}>{tool.name} · {tool.version}</option>)}</select></label><label className="text-[10px] text-gray-500 md:col-span-2">AI 任务内容<textarea aria-label="AI 巡检任务内容" value={draftPrompt} maxLength={AI_CLI_PROMPT_MAX_CHARS} onChange={event => setDraftPrompt(event.target.value)} placeholder="明确描述输入、执行动作、完成条件、失败处理和需要保留的证据" className="field mt-1 min-h-24 resize-y" /></label><div className="flex items-center justify-between text-[10px] text-gray-600 md:col-span-2"><span>{draftPrompt.length} / {AI_CLI_PROMPT_MAX_CHARS}；默认仅当前工程可写，无输出超时 30 分钟</span><button onClick={() => void create()} disabled={workflowRunning || busy === 'create' || !binding?.bindingId || !tools.length} className="rounded bg-blue-600 px-3 py-2 text-xs text-white disabled:opacity-40">添加到流程</button></div></section>
    <div className="flex flex-wrap items-center gap-2 rounded border border-[#30363d] bg-[#111820] px-3 py-2 text-[10px] text-gray-500"><span className="min-w-0 flex-1">每次运行记录任务顺序、AI CLI、模型、权限、开始/结束时间、输出和失败原因；旧版目录扫描任务继续兼容，但新建任务默认由 AI 执行。</span><button onClick={() => void exportEvidence()} disabled={!tasks.length} className="flex items-center gap-1 rounded border border-[#30363d] px-2 py-1 text-gray-300 disabled:opacity-40"><Download size={11} />导出全部 JSON 证据</button></div>
    {error && <p role="alert" className="rounded border border-red-500/20 bg-red-500/5 p-3 text-xs text-red-300">{error}</p>}{!binding?.bindingId && <p className="rounded border border-yellow-500/20 bg-yellow-500/5 p-3 text-xs text-yellow-300">当前工程未建立可恢复的目录授权。请先重新定位并扫描。</p>}
    <div className="space-y-3">{tasks.map((task, index) => <TaskCard key={task.id} task={task} index={index} count={tasks.length} latest={runs[task.id]} now={clock} tools={tools} calendarSupported={calendarSupported} busy={workflowRunning ? 'workflow' : busy} onMove={move} onUpdate={update} onRun={run} onRemove={remove} />)}{!tasks.length && <div className="rounded-xl border border-dashed border-[#30363d] py-16 text-center text-sm text-gray-600">尚未配置 AI 巡检任务。填写任务后加入流程，再按顺序启动。</div>}</div>
  </div>;
}

function TaskCard({ task, index, count, latest, now, tools, busy, calendarSupported, onMove, onUpdate, onRun, onRemove }: { task: ProjectInspectionTask; index: number; count: number; latest?: ProjectInspectionRun; now: number; tools: Array<AiCliTool>; busy: string; calendarSupported: boolean; onMove: (task: ProjectInspectionTask, position: number) => Promise<void>; onUpdate: (task: ProjectInspectionTask, patch: Parameters<typeof updateProjectInspectionTask>[1]) => Promise<void>; onRun: (task: ProjectInspectionTask) => Promise<void>; onRemove: (task: ProjectInspectionTask) => Promise<void> }) {
  const running = latest?.state === 'running' || busy === task.id || busy === 'workflow';
  return <article className="rounded-xl border border-[#30363d] bg-[#111820] p-4"><label className="mb-3 block text-[10px] text-gray-500">执行次数（每次触发）<input aria-label={`执行次数 ${task.name}`} type="number" min={1} max={100} value={task.executionCount ?? 1} disabled={running} onChange={event => { const value = Number(event.target.value); if (Number.isInteger(value) && value >= 1 && value <= 100) void onUpdate(task, { executionCount: value }); }} className="field mt-1 max-w-32" /><span className="mt-1 block">每次重复都会生成独立运行证据，历史记录不会覆盖。</span></label>
    <div className="flex flex-wrap items-start gap-3"><span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-500/10 text-[10px] text-blue-300">{index + 1}</span><div className="flex flex-col gap-1"><button aria-label={`上移 ${task.name}`} onClick={() => void onMove(task, index - 1)} disabled={running || index === 0} className="rounded border border-[#30363d] p-1 text-gray-400 disabled:opacity-20"><ArrowUp size={11} /></button><button aria-label={`下移 ${task.name}`} onClick={() => void onMove(task, index + 1)} disabled={running || index === count - 1} className="rounded border border-[#30363d] p-1 text-gray-400 disabled:opacity-20"><ArrowDown size={11} /></button></div><div className="min-w-0 flex-1"><div className="flex items-center gap-2"><b className="text-sm">{task.name}</b><span className={`rounded px-2 py-0.5 text-[9px] ${task.executor === 'ai' ? 'bg-purple-500/10 text-purple-300' : 'bg-blue-500/10 text-blue-300'}`}>{task.executor === 'ai' ? 'AI 任务' : '旧版扫描'}</span><span className={`rounded px-2 py-0.5 text-[9px] ${task.enabled ? 'bg-green-500/10 text-green-300' : 'bg-gray-500/10 text-gray-500'}`}>{task.enabled ? '已启用' : '已暂停'}</span></div><p className="mt-1 text-[10px] text-gray-600">流程第 {index + 1} 步 · {task.nextRunAt ? `下次运行 ${new Date(task.nextRunAt).toLocaleString()}` : '仅手动运行'}</p></div><button onClick={() => void onRun(task)} disabled={running} className="flex items-center gap-1 rounded border border-green-500/30 px-3 py-1.5 text-[10px] text-green-300 disabled:opacity-40"><Play size={11} />单独执行</button><button aria-label={`删除 ${task.name}`} onClick={() => void onRemove(task)} disabled={running} className="rounded p-2 text-red-400 disabled:opacity-40"><Trash2 size={13} /></button></div>
    <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
      {calendarSupported || task.schedule.kind === 'calendar'
        ? <InspectionScheduleEditor key={JSON.stringify(task.schedule)} schedule={task.schedule} disabled={running || !calendarSupported} onSave={schedule => void onUpdate(task, { schedule })} />
        : <label className="text-[10px] text-gray-500">运行条件<select value={task.schedule.kind === 'manual' ? 'manual' : task.schedule.intervalMinutes === 1440 ? 'daily' : 'weekly'} disabled={running} onChange={event => void onUpdate(task, { schedule: intervalSchedule(event.target.value) })} className="field mt-1"><option value="manual">仅手动</option><option value="daily">每天一次</option><option value="weekly">每周一次</option></select><span className="mt-1 block">更新并重启 Local Agent 后可设置具体时刻。</span></label>}<label className="flex items-center gap-2 self-end rounded border border-[#30363d] px-3 py-2 text-xs text-gray-400"><input type="checkbox" checked={task.enabled} disabled={running} onChange={event => void onUpdate(task, { enabled: event.target.checked })} />纳入自动流程</label></div>
    {task.executor === 'ai' && <div className="mt-3 grid gap-2 rounded border border-purple-500/20 bg-purple-500/[0.03] p-3 md:grid-cols-3"><label className="text-[10px] text-gray-500">AI CLI<select aria-label={`AI CLI ${task.name}`} value={task.toolId} disabled={running} onChange={event => void onUpdate(task, { toolId: event.target.value })} className="field mt-1">{tools.map(tool => <option key={tool.id} value={tool.id}>{tool.name}</option>)}</select></label><label className="text-[10px] text-gray-500">执行权限<select aria-label={`执行权限 ${task.name}`} value={task.accessMode ?? 'workspace-write'} disabled={running} onChange={event => void onUpdate(task, { accessMode: event.target.value as 'read-only' | 'workspace-write' | 'elevated' })} className="field mt-1"><option value="read-only">只读分析</option><option value="workspace-write">仅当前工程可写</option><option value="elevated">完整本机权限</option></select></label><label className="text-[10px] text-gray-500">无输出超时（分钟）<input aria-label={`无输出超时 ${task.name}`} type="number" min={1} max={60} defaultValue={(task.idleTimeoutMs ?? 1_800_000) / 60_000} disabled={running} onBlur={event => void onUpdate(task, { idleTimeoutMs: Number(event.target.value) * 60_000 })} className="field mt-1" /></label><label className="text-[10px] text-gray-500 md:col-span-3">任务内容<textarea aria-label={`任务内容 ${task.name}`} defaultValue={task.prompt} maxLength={AI_CLI_PROMPT_MAX_CHARS} disabled={running} onBlur={event => { if (event.target.value.trim() !== task.prompt) void onUpdate(task, { prompt: event.target.value.trim() }); }} className="field mt-1 min-h-20 resize-y" /></label></div>}
    {latest && <section className={`mt-3 rounded border p-3 text-xs ${latest.state === 'failed' || latest.state === 'interrupted' ? 'border-red-500/20 bg-red-500/5' : 'border-[#30363d] bg-[#0d1117]'}`}><div className="flex items-center gap-2">{latest.state === 'passed' || latest.state === 'unchanged' ? <CheckCircle2 size={13} className="text-green-400" /> : latest.state === 'running' ? <Loader2 size={13} className="animate-spin text-blue-400" /> : <AlertTriangle size={13} className="text-red-400" />}<b>{latest.error?.code === 'PROJECT_INSPECTION_PREVIOUS_TASK_FAILED' ? '前置失败，未执行' : stateLabel[latest.state]}</b><span className="ml-auto text-[9px] text-gray-600">{new Date(latest.startedAt).toLocaleString()}</span></div><p className="mt-1 text-[10px] text-gray-400">运行时长：{inspectionRunDuration(latest, now)}</p>{latest.aiResult?.content && <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-black/20 p-2 text-[10px] text-gray-400">{latest.aiResult.content}</pre>}{latest.report && <div className="mt-2 grid gap-1 text-[10px] text-gray-500 sm:grid-cols-3"><span>文件 {latest.report.fileCount}</span><span>源码 {latest.report.sourceFileCount}</span><span>产物 {latest.report.artifactCount}</span><span>扫描耗时 {latest.report.durationMs} ms</span><span>{latest.report.truncated ? `范围不完整 · 未扫描目录 ${latest.report.unscannedDirectoryCount}` : '扫描范围完整'}</span></div>}{latest.error && <p className="mt-2 text-[10px] text-red-300">{latest.error.code}：{latest.error.message}</p>}</section>}
  </article>;
}

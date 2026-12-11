import { randomUUID } from 'crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'fs/promises';
import { dirname } from 'path';

export const PROJECT_INSPECTION_SCHEMA_VERSION = 1;
const MAX_TASKS = 500;
const MAX_RUNS = 5000;
const MIN_INTERVAL_MINUTES = 60;
const MAX_INTERVAL_MINUTES = 7 * 24 * 60;
const MAX_TIMER_MS = 2_147_000_000;
const MAX_AI_PROMPT_CHARS = 16_000;
const MAX_AI_OUTPUT_CHARS = 64_000;
const MAX_EXECUTION_COUNT = 100;

const requestError = (code, message, statusCode = 400) => Object.assign(new Error(message), { code, statusCode });
const boundedText = (value, name, max = 200) => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > max || /[\0\r\n]/.test(text)) throw requestError('PROJECT_INSPECTION_INVALID_INPUT', `${name}必须为 1-${max} 个有效字符`);
  return text;
};
const optionalText = (value, name, max) => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length > max || /\0/.test(text)) throw requestError('PROJECT_INSPECTION_INVALID_INPUT', `${name}不能超过 ${max} 个字符且不能包含空字符`);
  return text;
};
const requiredContent = (value, name, max) => {
  const text = optionalText(value, name, max);
  if (!text) throw requestError('PROJECT_INSPECTION_INVALID_INPUT', `${name}不能为空`);
  return text;
};
const normalizeSchedule = value => {
  if (!value || value.kind === 'manual') return { kind: 'manual' };
  if (value.kind === 'calendar') {
    const { frequency, time, weekday } = value;
    if ((frequency !== 'daily' && frequency !== 'weekly') || typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)
      || (frequency === 'weekly' && (!Number.isInteger(weekday) || weekday < 0 || weekday > 6))) {
      throw requestError('PROJECT_INSPECTION_INVALID_SCHEDULE', '定时巡检需填写有效的执行时间和星期');
    }
    return { kind: 'calendar', frequency, time, ...(frequency === 'weekly' ? { weekday } : {}) };
  }
  const intervalMinutes = Number(value.intervalMinutes);
  if (value.kind !== 'interval' || !Number.isInteger(intervalMinutes) || intervalMinutes < MIN_INTERVAL_MINUTES || intervalMinutes > MAX_INTERVAL_MINUTES) throw requestError('PROJECT_INSPECTION_INVALID_SCHEDULE', `巡检间隔必须为 ${MIN_INTERVAL_MINUTES}-${MAX_INTERVAL_MINUTES} 分钟`);
  return { kind: 'interval', intervalMinutes };
};
const nextRunAt = (schedule, from) => {
  if (schedule.kind === 'manual') return undefined;
  if (schedule.kind === 'interval') return new Date(from + schedule.intervalMinutes * 60_000).toISOString();
  const date = new Date(from);
  const [hours, minutes] = schedule.time.split(':').map(Number);
  const weekly = schedule.frequency === 'weekly';
  const offset = weekly ? (schedule.weekday - date.getDay() + 7) % 7 : 0;
  const at = days => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, hours, minutes);
  const candidate = at(offset);
  return (candidate.getTime() > from ? candidate : at(offset + (weekly ? 7 : 1))).toISOString();
};
const publicTask = task => ({ ...task });
const publicRun = run => ({ ...run });

export function createProjectInspectionService({ stateFile, resolveProjectBinding, scanProject, executeAiTask, cancelAiTask, now = Date.now, scheduleTimeout = setTimeout, cancelTimeout = clearTimeout } = {}) {
  if (!stateFile || typeof resolveProjectBinding !== 'function' || typeof scanProject !== 'function') throw new Error('Project inspection service dependencies are incomplete');
  let loaded = false, loadPromise = null, saveQueue = Promise.resolve(), timer = null;
  let tasks = [], runs = [], active = new Set(), activeProjects = new Map();

  const orderedProjectTasks = (projectId, source = tasks) => source.filter(task => task.projectId === projectId).sort((left, right) => left.workflowOrder - right.workflowOrder || left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
  const normalizeWorkflowOrder = () => {
    for (const projectId of new Set(tasks.map(task => task.projectId))) {
      const projectTasks = tasks.filter(task => task.projectId === projectId).map((task, index) => ({ task, index }));
      projectTasks.sort((left, right) => {
        const leftOrder = Number.isSafeInteger(left.task.workflowOrder) && left.task.workflowOrder >= 0 ? left.task.workflowOrder : left.index;
        const rightOrder = Number.isSafeInteger(right.task.workflowOrder) && right.task.workflowOrder >= 0 ? right.task.workflowOrder : right.index;
        return leftOrder - rightOrder || left.index - right.index;
      });
      projectTasks.forEach(({ task }, index) => { task.workflowOrder = index; });
    }
  };

  const load = async () => {
    if (loaded) return;
    if (!loadPromise) loadPromise = (async () => {
      try {
        const value = JSON.parse(await readFile(stateFile, 'utf8'));
        if (value?.schemaVersion === PROJECT_INSPECTION_SCHEMA_VERSION) {
          tasks = Array.isArray(value.tasks) ? value.tasks.slice(0, MAX_TASKS).map(task => ({ ...task, executionCount: Number.isInteger(task?.executionCount) && task.executionCount >= 1 && task.executionCount <= MAX_EXECUTION_COUNT ? task.executionCount : 1 })) : [];
          runs = Array.isArray(value.runs) ? value.runs.slice(-MAX_RUNS).map(run => run?.state === 'running' ? { ...run, state: 'interrupted', endedAt: new Date(now()).toISOString(), error: { code: 'AGENT_RESTARTED', message: 'Local Agent 重启，无法确认上次巡检是否完成' } } : run).filter(Boolean) : [];
        }
        normalizeWorkflowOrder();
      } catch (error) { if (error?.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
      loaded = true;
    })().finally(() => { loadPromise = null; });
    await loadPromise;
  };
  const save = () => {
    const serialized = JSON.stringify({ schemaVersion: PROJECT_INSPECTION_SCHEMA_VERSION, tasks, runs }, null, 2);
    const persist = async () => {
      await mkdir(dirname(stateFile), { recursive: true });
      const temporary = `${stateFile}.${process.pid}.${randomUUID()}.tmp`;
      try { await writeFile(temporary, serialized, { encoding: 'utf8', mode: 0o600, flag: 'wx' }); await rename(temporary, stateFile); }
      finally { await rm(temporary, { force: true }).catch(() => undefined); }
    };
    const pending = saveQueue.then(persist, persist); saveQueue = pending.catch(() => undefined); return pending;
  };
  const planTimer = () => {
    if (timer) cancelTimeout(timer); timer = null;
    const due = tasks.filter(task => task.enabled && task.nextRunAt && !activeProjects.has(task.projectId) && !active.has(task.id)).map(task => Date.parse(task.nextRunAt)).filter(Number.isFinite).sort((a, b) => a - b)[0];
    if (due === undefined) return;
    timer = scheduleTimeout(() => { timer = null; void runDue(); }, Math.max(0, Math.min(MAX_TIMER_MS, due - now())));
    timer?.unref?.();
  };
  const finishSchedule = task => {
    task.lastRunAt = new Date(now()).toISOString();
    task.nextRunAt = task.enabled ? nextRunAt(task.schedule, now()) : undefined;
    task.updatedAt = task.lastRunAt;
  };
  const recordBlockedRun = async (task, trigger, blockingRun) => {
    const timestamp = new Date(now()).toISOString();
    const run = {
      schemaVersion: PROJECT_INSPECTION_SCHEMA_VERSION,
      id: randomUUID(),
      taskId: task.id,
      projectId: task.projectId,
      taskName: task.name,
      trigger,
      state: 'failed',
      startedAt: timestamp,
      endedAt: timestamp,
      error: blockingRun ? {
        code: 'PROJECT_INSPECTION_PREVIOUS_TASK_FAILED',
        message: `前置任务“${blockingRun.taskName}”失败，当前任务未执行`,
      } : { code: 'PROJECT_INSPECTION_WORKFLOW_CANCELLED', message: '巡检流程已停止，当前任务未执行' },
      blockedByRunId: blockingRun?.id,
      blockedByTaskId: blockingRun?.taskId,
    };
    runs = [...runs, run].slice(-MAX_RUNS);
    finishSchedule(task);
    await save();
    return run;
  };
  const runTask = async (taskId, trigger = 'manual', planAfterRun = true, workflow = null) => {
    await load();
    const task = tasks.find(item => item.id === taskId);
    if (!task) throw requestError('PROJECT_INSPECTION_TASK_MISSING', '工程巡检任务不存在', 404);
    if (!workflow && activeProjects.has(task.projectId)) throw requestError('PROJECT_INSPECTION_ALREADY_RUNNING', '该工程的 AI 巡检流程正在运行', 409);
    if (active.has(taskId)) throw requestError('PROJECT_INSPECTION_ALREADY_RUNNING', '该工程巡检正在运行', 409);
    const startedAt = new Date(now()).toISOString();
    const run = { schemaVersion: PROJECT_INSPECTION_SCHEMA_VERSION, id: randomUUID(), taskId, projectId: task.projectId, taskName: task.name, trigger, state: 'running', startedAt };
    active.add(taskId);
    runs = [...runs, run].slice(-MAX_RUNS);
    try { await save(); } catch (error) { active.delete(taskId); throw error; }
    const execution = (async () => {
      try {
        const isCancelled = () => workflow?.cancelled === true;
        if (isCancelled()) throw requestError('AI_CLI_CANCELLED', '巡检流程已停止');
        if (task.executor === 'ai') {
          if (typeof executeAiTask !== 'function') throw requestError('PROJECT_INSPECTION_AI_UNAVAILABLE', '当前 Local Agent 不支持 AI 自动巡检', 503);
          const result = await executeAiTask(publicTask(task), isCancelled);
          run.state = 'passed';
          run.aiResult = { toolId: task.toolId, model: task.model || undefined, accessMode: task.accessMode, content: String(result?.content || '').slice(0, MAX_AI_OUTPUT_CHARS), sessionId: result?.sessionId || undefined };
        } else {
          const binding = await resolveProjectBinding(task.bindingId);
          const result = await scanProject(binding.path, { scanMode: task.scanMode });
          const changed = !task.lastFingerprint || task.lastFingerprint !== result.sourceFingerprint;
          run.state = changed ? 'passed' : 'unchanged';
          run.sourceFingerprint = result.sourceFingerprint;
          run.previousFingerprint = task.lastFingerprint;
          run.report = { changed, rootName: result.rootName, durationMs: result.durationMs, scanMode: result.inventory.scanMode, fileCount: result.inventory.fileCount, directoryCount: result.inventory.directoryCount, sourceFileCount: result.inventory.sourceFileCount, configFileCount: result.inventory.configFileCount, artifactCount: result.inventory.artifactCount, truncated: result.inventory.truncated, limitReasons: result.inventory.limitReasons ?? [], unscannedDirectoryCount: result.inventory.unscannedDirectoryCount ?? 0, warnings: result.inventory.warnings.slice(0, 100) };
          task.lastFingerprint = result.sourceFingerprint;
        }
      } catch (error) {
        run.state = 'failed'; run.error = { code: error?.code || 'PROJECT_INSPECTION_FAILED', message: String(error?.message || error).slice(0, 1000) };
      } finally {
        run.endedAt = new Date(now()).toISOString(); finishSchedule(task);
        try { await save(); } finally { active.delete(taskId); if (planAfterRun) planTimer(); }
      }
      return publicRun(run);
    })();
    if (planAfterRun) planTimer(); return execution;
  };
  const runTaskRepeated = async (taskId, trigger = 'manual', planAfterRun = true, workflow = null) => {
    await load();
    const task = tasks.find(item => item.id === taskId);
    const count = task?.executionCount ?? 1;
    let lastRun;
    for (let index = 0; index < count; index += 1) lastRun = await runTask(taskId, trigger, planAfterRun && index === count - 1, workflow);
    return lastRun;
  };
  const workflowStatus = projectId => {
    const workflow = activeProjects.get(projectId);
    return {
      schemaVersion: PROJECT_INSPECTION_SCHEMA_VERSION,
      state: !workflow ? 'idle' : workflow.cancelled ? 'stopping' : workflow.pause ? workflow.currentTask ? 'pausing' : 'paused' : 'running',
      currentTaskName: workflow?.currentTask?.name,
      completed: workflow?.completed ?? 0,
      total: workflow?.total ?? 0,
    };
  };
  const runOrderedTasks = async (projectId, projectTasks, trigger) => {
    if (activeProjects.has(projectId)) throw requestError('PROJECT_INSPECTION_ALREADY_RUNNING', '该工程的 AI 巡检流程正在运行', 409);
    if (projectTasks.some(task => active.has(task.id))) throw requestError('PROJECT_INSPECTION_ALREADY_RUNNING', '该工程的巡检任务正在运行', 409);
    const workflow = { pause: null, cancelled: false, currentTask: null, completed: 0, total: projectTasks.length };
    activeProjects.set(projectId, workflow);
    const workflowRuns = [];
    try {
      let blockingRun = null;
      for (const task of projectTasks.sort((left, right) => left.workflowOrder - right.workflowOrder)) {
        while (workflow.pause && !blockingRun && !workflow.cancelled) await workflow.pause.wait;
        workflow.currentTask = task;
        const skipped = Boolean(blockingRun || workflow.cancelled);
        const run = skipped ? await recordBlockedRun(task, trigger, blockingRun) : await runTaskRepeated(task.id, trigger, false, workflow);
        workflow.currentTask = null;
        workflowRuns.push(run);
        workflow.completed += 1;
        if (!skipped && (run.state === 'failed' || run.state === 'interrupted')) blockingRun = run;
      }
      return { schemaVersion: PROJECT_INSPECTION_SCHEMA_VERSION, projectId, state: blockingRun ? 'failed' : workflow.cancelled ? 'cancelled' : 'passed', runs: workflowRuns };
    } finally { activeProjects.delete(projectId); planTimer(); }
  };
  async function runDue() {
    await load();
    const timestamp = now(), due = tasks.filter(task => task.enabled && task.nextRunAt && Date.parse(task.nextRunAt) <= timestamp && !active.has(task.id) && !activeProjects.has(task.projectId));
    const byProject = new Map();
    for (const task of due) byProject.set(task.projectId, [...(byProject.get(task.projectId) ?? []), task]);
    await Promise.allSettled([...byProject.entries()].map(([projectId, projectTasks]) => runOrderedTasks(projectId, projectTasks, 'schedule')));
    if (!byProject.size) planTimer();
  }

  return {
    async start() { await load(); await save(); planTimer(); },
    stop() { if (timer) cancelTimeout(timer); timer = null; },
    async listTasks(projectId = '') { await load(); return (projectId ? orderedProjectTasks(projectId) : tasks.slice().sort((left, right) => left.projectId.localeCompare(right.projectId) || left.workflowOrder - right.workflowOrder)).map(publicTask); },
    async listRuns(taskId = '') { await load(); return runs.filter(run => !taskId || run.taskId === taskId).slice().reverse().map(publicRun); },
    async create(input) {
      await load(); if (tasks.length >= MAX_TASKS) throw requestError('PROJECT_INSPECTION_CAPACITY', `工程巡检任务已达到 ${MAX_TASKS} 个上限`, 409);
      const timestamp = now(), schedule = normalizeSchedule(input?.schedule);
      const projectId = boundedText(input?.projectId, '工程标识', 160);
      for (const existing of tasks) if (existing.projectId === projectId) existing.workflowOrder += 1;
      const executor = input?.executor === 'ai' ? 'ai' : 'scan';
      const executionCount = Number(input?.executionCount ?? 1);
      if (!Number.isSafeInteger(executionCount) || executionCount < 1 || executionCount > MAX_EXECUTION_COUNT) throw requestError('PROJECT_INSPECTION_INVALID_INPUT', `巡检执行次数必须为 1-${MAX_EXECUTION_COUNT} 的整数`);
      const task = { schemaVersion: PROJECT_INSPECTION_SCHEMA_VERSION, id: randomUUID(), projectId, bindingId: boundedText(input?.bindingId, '目录授权标识', 160), name: boundedText(input?.name || '工程健康巡检', '任务名称'), enabled: input?.enabled !== false, executor, scanMode: input?.scanMode === 'extended' ? 'extended' : 'standard', executionCount, schedule, workflowOrder: 0, ...(executor === 'ai' ? { toolId: boundedText(input?.toolId, 'AI CLI 工具标识', 80), prompt: requiredContent(input?.prompt, 'AI 任务内容', MAX_AI_PROMPT_CHARS), model: optionalText(input?.model, '模型标识', 128), accessMode: ['read-only', 'workspace-write', 'elevated'].includes(input?.accessMode) ? input.accessMode : 'workspace-write', idleTimeoutMs: Number.isInteger(input?.idleTimeoutMs) && input.idleTimeoutMs >= 60_000 && input.idleTimeoutMs <= 3_600_000 ? input.idleTimeoutMs : 1_800_000 } : {}), createdAt: new Date(timestamp).toISOString(), updatedAt: new Date(timestamp).toISOString(), nextRunAt: input?.enabled !== false ? nextRunAt(schedule, timestamp) : undefined };
      tasks = [task, ...tasks]; await save(); planTimer(); return publicTask(task);
    },
    async update(id, input) {
      await load(); const task = tasks.find(item => item.id === id); if (!task) throw requestError('PROJECT_INSPECTION_TASK_MISSING', '工程巡检任务不存在', 404);
      if (active.has(id) || activeProjects.has(task.projectId)) throw requestError('PROJECT_INSPECTION_ALREADY_RUNNING', 'AI 巡检流程运行期间不能修改任务配置', 409);
      if (input?.name !== undefined) task.name = boundedText(input.name, '任务名称');
      if (input?.enabled !== undefined) task.enabled = input.enabled === true;
      if (input?.scanMode !== undefined) task.scanMode = input.scanMode === 'extended' ? 'extended' : 'standard';
      if (input?.executionCount !== undefined) { const count = Number(input.executionCount); if (!Number.isSafeInteger(count) || count < 1 || count > MAX_EXECUTION_COUNT) throw requestError('PROJECT_INSPECTION_INVALID_INPUT', `巡检执行次数必须为 1-${MAX_EXECUTION_COUNT} 的整数`); task.executionCount = count; }
      if (input?.schedule !== undefined) task.schedule = normalizeSchedule(input.schedule);
      if (task.executor === 'ai') {
        if (input?.prompt !== undefined) task.prompt = requiredContent(input.prompt, 'AI 任务内容', MAX_AI_PROMPT_CHARS);
        if (input?.toolId !== undefined) task.toolId = boundedText(input.toolId, 'AI CLI 工具标识', 80);
        if (input?.model !== undefined) task.model = optionalText(input.model, '模型标识', 128);
        if (input?.accessMode !== undefined) { if (!['read-only', 'workspace-write', 'elevated'].includes(input.accessMode)) throw requestError('PROJECT_INSPECTION_INVALID_INPUT', 'AI 执行权限无效'); task.accessMode = input.accessMode; }
        if (input?.idleTimeoutMs !== undefined) { const timeout = Number(input.idleTimeoutMs); if (!Number.isInteger(timeout) || timeout < 60_000 || timeout > 3_600_000) throw requestError('PROJECT_INSPECTION_INVALID_INPUT', 'AI 无输出超时必须为 60000-3600000 毫秒'); task.idleTimeoutMs = timeout; }
      }
      if (input?.workflowPosition !== undefined) {
        const projectTasks = orderedProjectTasks(task.projectId);
        const position = Number(input.workflowPosition);
        if (!Number.isSafeInteger(position) || position < 0 || position >= projectTasks.length) throw requestError('PROJECT_INSPECTION_INVALID_POSITION', `流程位置必须为 0-${Math.max(0, projectTasks.length - 1)} 的整数`);
        if (projectTasks.some(item => active.has(item.id))) throw requestError('PROJECT_INSPECTION_ALREADY_RUNNING', '流程运行期间不能调整巡检顺序', 409);
        const currentIndex = projectTasks.findIndex(item => item.id === id);
        projectTasks.splice(position, 0, projectTasks.splice(currentIndex, 1)[0]);
        projectTasks.forEach((item, index) => { item.workflowOrder = index; item.updatedAt = new Date(now()).toISOString(); });
      }
      task.updatedAt = new Date(now()).toISOString();
      if (input?.enabled !== undefined || input?.schedule !== undefined) task.nextRunAt = task.enabled ? nextRunAt(task.schedule, now()) : undefined;
      await save(); planTimer(); return publicTask(task);
    },
    async remove(id) { await load(); const removed = tasks.find(task => task.id === id); if (active.has(id) || (removed && activeProjects.has(removed.projectId))) throw requestError('PROJECT_INSPECTION_ALREADY_RUNNING', '请先等待巡检流程结束', 409); const before = tasks.length; tasks = tasks.filter(task => task.id !== id); if (tasks.length === before) return false; if (removed) orderedProjectTasks(removed.projectId).forEach((task, index) => { task.workflowOrder = index; }); await save(); planTimer(); return true; },
    async runWorkflow(projectId) { await load(); const normalized = boundedText(projectId, '工程标识', 160); const selected = orderedProjectTasks(normalized).filter(task => task.enabled); if (!selected.length) throw requestError('PROJECT_INSPECTION_WORKFLOW_EMPTY', '没有已启用的 AI 巡检任务', 409); return runOrderedTasks(normalized, selected, 'manual'); },
    async getWorkflowStatus(projectId) { await load(); return workflowStatus(boundedText(projectId, '工程标识', 160)); },
    async controlWorkflow(projectId, action) {
      await load();
      const normalized = boundedText(projectId, '工程标识', 160), workflow = activeProjects.get(normalized);
      if (action !== 'pause' && action !== 'resume') throw requestError('PROJECT_INSPECTION_INVALID_INPUT', '巡检流程操作无效');
      if (!workflow || workflow.cancelled) throw requestError('PROJECT_INSPECTION_NOT_RUNNING', '当前没有可暂停或继续的巡检流程', 409);
      if (action === 'pause' && !workflow.pause) {
        let release;
        const wait = new Promise(resolve => { release = resolve; });
        workflow.pause = { wait, release };
        planTimer();
      }
      if (action === 'resume' && workflow.pause) {
        workflow.pause.release();
        workflow.pause = null;
      }
      return workflowStatus(normalized);
    },
    async cancelWorkflow(projectId) {
      await load();
      const normalized = boundedText(projectId, '工程标识', 160), workflow = activeProjects.get(normalized);
      if (!workflow) {
        const running = orderedProjectTasks(normalized).find(task => active.has(task.id));
        return Boolean(running && cancelAiTask?.(running.id));
      }
      workflow.cancelled = true;
      workflow.pause?.release();
      workflow.pause = null;
      if (workflow.currentTask) cancelAiTask?.(workflow.currentTask.id);
      return true;
    },
    run: runTaskRepeated,
  };
}

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createProjectInspectionService } from './project-inspection-service.js';

const scanResult = fingerprint => ({ sourceFingerprint: fingerprint, rootName: 'firmware', durationMs: 12, inventory: { scanMode: 'standard', fileCount: 3, directoryCount: 1, sourceFileCount: 1, configFileCount: 1, artifactCount: 1, truncated: false, limitReasons: Array(), warnings: Array() } });

test('persists tasks and marks an unchanged repeat without losing evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-inspection-'));
  try {
    const stateFile = join(root, 'state.json'); let fingerprint = 'a'.repeat(64);
    const dependencies = { stateFile, resolveProjectBinding: async () => ({ path: root }), scanProject: async () => scanResult(fingerprint) };
    const service = createProjectInspectionService(dependencies);
    const task = await service.create({ projectId: 'project-1', bindingId: 'binding-1', name: '每日巡检', enabled: true, schedule: { kind: 'manual' } });
    const first = await service.run(task.id);
    const second = await service.run(task.id);
    assert.equal(first.state, 'passed'); assert.equal(second.state, 'unchanged'); assert.equal(second.previousFingerprint, fingerprint);
    const restored = createProjectInspectionService(dependencies);
    assert.equal((await restored.listTasks('project-1')).length, 1);
    assert.deepEqual((await restored.listRuns(task.id)).map(run => run.state), ['unchanged', 'passed']);
    assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).schemaVersion, 1);
    fingerprint = 'b'.repeat(64);
    assert.equal((await restored.run(task.id)).state, 'passed');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('executes the configured count as separate preserved runs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-inspection-count-'));
  try {
    const service = createProjectInspectionService({ stateFile: join(root, 'state.json'), resolveProjectBinding: async () => ({ path: root }), scanProject: async () => scanResult(randomUUID()) });
    const task = await service.create({ projectId: 'p', bindingId: 'b', name: '重复巡检', executionCount: 3, schedule: { kind: 'manual' } });
    await service.run(task.id);
    assert.equal((await service.listRuns(task.id)).length, 3);
    assert.equal((await service.listTasks('p'))[0].executionCount, 3);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('migrates legacy task order and persists stable workflow positions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-inspection-order-'));
  try {
    const stateFile = join(root, 'state.json');
    const base = { schemaVersion: 1, projectId: 'p', bindingId: 'b', enabled: true, scanMode: 'standard', schedule: { kind: 'manual' }, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    await writeFile(stateFile, JSON.stringify({ schemaVersion: 1, tasks: [{ ...base, id: 'legacy-a', name: '旧步骤 A' }, { ...base, id: 'legacy-b', name: '旧步骤 B' }], runs: Array() }));
    const service = createProjectInspectionService({ stateFile, resolveProjectBinding: async () => ({ path: root }), scanProject: async () => scanResult('a'.repeat(64)) });

    await service.start();

    assert.deepEqual((await service.listTasks('p')).map(task => [task.id, task.workflowOrder]), [['legacy-a', 0], ['legacy-b', 1]]);
    assert.deepEqual(JSON.parse(await readFile(stateFile, 'utf8')).tasks.map(task => task.workflowOrder), [0, 1]);
    service.stop();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('rejects invalid workflow positions and reordering while the workflow is active', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-inspection-order-guard-'));
  let releaseScan;
  const scanGate = new Promise(resolve => { releaseScan = resolve; });
  try {
    const service = createProjectInspectionService({
      stateFile: join(root, 'state.json'),
      resolveProjectBinding: async bindingId => ({ path: join(root, bindingId) }),
      scanProject: async () => { await scanGate; return scanResult('d'.repeat(64)); },
    });
    await service.start();
    const second = await service.create({ projectId: 'p', bindingId: 'second', name: '第二项', schedule: { kind: 'manual' } });
    const first = await service.create({ projectId: 'p', bindingId: 'first', name: '第一项', schedule: { kind: 'manual' } });

    await assert.rejects(service.update(first.id, { workflowPosition: 2 }), error => error.code === 'PROJECT_INSPECTION_INVALID_POSITION' && error.statusCode === 400);
    const running = service.run(first.id);
    for (let attempt = 0; attempt < 20 && !(await service.listRuns(first.id)).length; attempt += 1) await new Promise(resolve => setTimeout(resolve, 5));
    await assert.rejects(service.update(second.id, { workflowPosition: 0 }), error => error.code === 'PROJECT_INSPECTION_ALREADY_RUNNING' && error.statusCode === 409);
    releaseScan();
    await running;
    service.stop();
  } finally {
    releaseScan?.();
    await rm(root, { recursive: true, force: true });
  }
});

test('saves local calendar times and keeps legacy intervals after restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-inspection-calendar-'));
  let now = new Date(2026, 0, 5, 8, 30).getTime();
  let scheduled;
  const options = {
    stateFile: join(root, 'state.json'), now: () => now,
    resolveProjectBinding: async () => ({ path: root }),
    scanProject: async () => scanResult('a'.repeat(64)),
    scheduleTimeout: callback => { scheduled = callback; return { unref() {} }; }, cancelTimeout: () => {},
  };
  try {
    const service = createProjectInspectionService(options);
    const input = { projectId: 'p', bindingId: 'b', name: 'Calendar' };
    const daily = await service.create({ ...input, schedule: { kind: 'calendar', frequency: 'daily', time: '09:15' } });
    const weekly = await service.create({ ...input, schedule: { kind: 'calendar', frequency: 'weekly', weekday: 3, time: '18:05' } });
    const legacy = await service.create({ ...input, schedule: { kind: 'interval', intervalMinutes: 120 } });
    assert.equal(daily.nextRunAt, new Date(2026, 0, 5, 9, 15).toISOString());
    assert.equal(weekly.nextRunAt, new Date(2026, 0, 7, 18, 5).toISOString());
    assert.equal(legacy.nextRunAt, new Date(2026, 0, 5, 10, 30).toISOString());
    await assert.rejects(service.update(daily.id, { schedule: { kind: 'calendar', frequency: 'daily', time: '24:00' } }), { code: 'PROJECT_INSPECTION_INVALID_SCHEDULE' });
    await assert.rejects(service.update(weekly.id, { schedule: { kind: 'calendar', frequency: 'weekly', weekday: 7, time: '18:05' } }), { code: 'PROJECT_INSPECTION_INVALID_SCHEDULE' });
    const restored = createProjectInspectionService(options);
    assert.deepEqual((await restored.listTasks('p')).map(task => task.schedule), [legacy.schedule, weekly.schedule, daily.schedule]);
    await restored.start();
    now = new Date(2026, 0, 7, 18, 5).getTime();
    scheduled();
    const savedRuns = async () => JSON.parse(await readFile(options.stateFile, 'utf8')).runs.filter(run => run.endedAt);
    for (let attempt = 0; attempt < 100 && ((await restored.listRuns()).length < 3 || (await restored.getWorkflowStatus('p')).state !== 'idle'); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.deepEqual((await savedRuns()).map(run => [run.trigger, run.state]), [['schedule', 'passed'], ['schedule', 'passed'], ['schedule', 'passed']]);
    const tasks = await restored.listTasks('p');
    assert.equal(tasks.find(task => task.id === weekly.id).nextRunAt, new Date(2026, 0, 14, 18, 5).toISOString());
    assert.equal(tasks.find(task => task.id === daily.id).nextRunAt, new Date(2026, 0, 8, 9, 15).toISOString());
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('records binding failures and validates bounded schedules', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-inspection-'));
  try {
    const service = createProjectInspectionService({ stateFile: join(root, 'state.json'), resolveProjectBinding: async () => { throw Object.assign(new Error('请重新定位'), { code: 'PROJECT_BINDING_UNAVAILABLE' }); }, scanProject: async () => scanResult('a'.repeat(64)) });
    await assert.rejects(service.create({ projectId: 'p', bindingId: 'b', name: 'bad', schedule: { kind: 'interval', intervalMinutes: 1 } }), error => error.code === 'PROJECT_INSPECTION_INVALID_SCHEDULE');
    const task = await service.create({ projectId: 'p', bindingId: 'b', name: '巡检', schedule: { kind: 'manual' } });
    const run = await service.run(task.id);
    assert.equal(run.state, 'failed'); assert.equal(run.error.code, 'PROJECT_BINDING_UNAVAILABLE');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('rejects concurrent runs for the same project task', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-inspection-'));
  try {
    let release;
    const blocked = new Promise(resolve => { release = resolve; });
    const service = createProjectInspectionService({ stateFile: join(root, 'state.json'), resolveProjectBinding: async () => ({ path: root }), scanProject: async () => { await blocked; return scanResult('a'.repeat(64)); } });
    const task = await service.create({ projectId: 'p', bindingId: 'b', name: '巡检', schedule: { kind: 'manual' } });
    const first = service.run(task.id);
    await assert.rejects(service.run(task.id), error => error.code === 'PROJECT_INSPECTION_ALREADY_RUNNING');
    release();
    assert.equal((await first).state, 'passed');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('runs AI automation tasks one at a time and blocks downstream work after a failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-ai-inspection-'));
  try {
    const calls = Array(); let activeExecutions = 0, maximumActiveExecutions = 0;
    const service = createProjectInspectionService({
      stateFile: join(root, 'state.json'),
      resolveProjectBinding: async () => ({ path: root }),
      scanProject: async () => scanResult('a'.repeat(64)),
      executeAiTask: async task => {
        calls.push(task.name); activeExecutions += 1; maximumActiveExecutions = Math.max(maximumActiveExecutions, activeExecutions);
        await new Promise(resolve => setTimeout(resolve, 5)); activeExecutions -= 1;
        if (task.name === '第二步') throw Object.assign(new Error('AI command failed'), { code: 'AI_CLI_EXITED' });
        return { sessionId: `session-${task.workflowOrder}`, content: `completed:${task.prompt}` };
      },
    });
    const input = (name, prompt) => ({ projectId: 'p', bindingId: 'b', name, executor: 'ai', toolId: 'codex', prompt, accessMode: 'workspace-write', idleTimeoutMs: 60_000, schedule: { kind: 'manual' } });
    const third = await service.create(input('第三步', 'verify report'));
    const second = await service.create(input('第二步', 'run tests'));
    const first = await service.create(input('第一步', 'inspect source\nretain evidence'));

    const result = await service.runWorkflow('p');

    assert.equal(result.state, 'failed');
    assert.deepEqual(calls, ['第一步', '第二步']);
    assert.equal(maximumActiveExecutions, 1);
    assert.equal(result.runs[0].aiResult.content, 'completed:inspect source\nretain evidence');
    assert.equal(result.runs[1].error.code, 'AI_CLI_EXITED');
    assert.equal(result.runs[2].taskId, third.id);
    assert.equal(result.runs[2].error.code, 'PROJECT_INSPECTION_PREVIOUS_TASK_FAILED');
    assert.equal(result.runs[2].blockedByTaskId, second.id);
    assert.equal(result.runs[0].taskId, first.id);
    service.stop();
  } finally { await rm(root, { recursive: true, force: true }); }
});

for (const action of ['resume', 'stop']) test(`pauses between tasks and can ${action} without rerunning completed work`, async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-inspection-pause-'));
  let startFirst, finishFirst, workflow;
  const started = new Promise(resolve => { startFirst = resolve; });
  const pending = new Promise(resolve => { finishFirst = resolve; });
  const calls = [];
  const service = createProjectInspectionService({
    stateFile: join(root, 'state.json'),
    resolveProjectBinding: async () => ({ path: root }),
    scanProject: async () => scanResult('a'.repeat(64)),
    executeAiTask: async task => {
      calls.push(task.name);
      if (task.name === 'first') { startFirst(); await pending; }
      return { content: task.name };
    },
  });
  try {
    for (const name of ['second', 'first']) await service.create({ projectId: 'p', bindingId: 'b', name, executor: 'ai', toolId: 'codex', prompt: name });
    workflow = service.runWorkflow('p');
    await started;
    assert.equal((await service.controlWorkflow('p', 'pause')).state, 'pausing');
    finishFirst();
    for (let attempt = 0; attempt < 50 && (await service.getWorkflowStatus('p')).state !== 'paused'; attempt++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.deepEqual(await service.getWorkflowStatus('p'), { schemaVersion: 1, state: 'paused', currentTaskName: undefined, completed: 1, total: 2 });
    assert.deepEqual(calls, ['first']);
    await assert.rejects(service.runWorkflow('p'), { code: 'PROJECT_INSPECTION_ALREADY_RUNNING' });
    if (action === 'resume') {
      assert.equal((await service.controlWorkflow('p', 'resume')).state, 'running');
      assert.equal((await workflow).state, 'passed');
      assert.deepEqual(calls, ['first', 'second']);
    } else {
      assert.equal(await service.cancelWorkflow('p'), true);
      const result = await workflow;
      assert.equal(result.state, 'cancelled');
      assert.equal(result.runs[1].error.code, 'PROJECT_INSPECTION_WORKFLOW_CANCELLED');
      assert.deepEqual(calls, ['first']);
    }
    assert.equal((await service.getWorkflowStatus('p')).state, 'idle');
    assert.equal((await service.listRuns()).find(run => run.taskName === 'first').aiResult.content, 'first');
  } finally {
    finishFirst();
    await service.cancelWorkflow('p');
    await workflow?.catch(() => undefined);
    service.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test('cancels the active AI workflow task and preserves blocked downstream evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-ai-inspection-cancel-'));
  let rejectExecution;
  try {
    const service = createProjectInspectionService({
      stateFile: join(root, 'state.json'),
      resolveProjectBinding: async () => ({ path: root }),
      scanProject: async () => scanResult('a'.repeat(64)),
      executeAiTask: async () => await new Promise((_resolve, reject) => { rejectExecution = reject; }),
      cancelAiTask: () => { rejectExecution?.(Object.assign(new Error('cancelled'), { code: 'AI_CLI_CANCELLED' })); return true; },
    });
    const input = name => ({ projectId: 'p', bindingId: 'b', name, executor: 'ai', toolId: 'codex', prompt: name, schedule: { kind: 'manual' } });
    const downstream = await service.create(input('downstream'));
    const active = await service.create(input('active'));
    const running = service.runWorkflow('p');
    for (let attempt = 0; attempt < 100 && !rejectExecution; attempt += 1) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(typeof rejectExecution, 'function');

    assert.equal(await service.cancelWorkflow('p'), true);
    const result = await running;

    assert.equal(result.state, 'failed');
    assert.equal(result.runs[0].error.code, 'AI_CLI_CANCELLED');
    assert.equal(result.runs[1].taskId, downstream.id);
    assert.equal(result.runs[1].error.code, 'PROJECT_INSPECTION_PREVIOUS_TASK_FAILED');
    assert.equal(await service.cancelWorkflow('p'), false);
  } finally { rejectExecution?.(new Error('cleanup')); await rm(root, { recursive: true, force: true }); }
});

test('runs due tasks sequentially per project and records downstream tasks as blocked after a failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-inspection-'));
  try {
    let clock = 0, scheduled, scheduleCount = 0;
    const calls = [];
    const service = createProjectInspectionService({
      stateFile: join(root, 'state.json'),
      now: () => clock,
      scheduleTimeout: callback => { scheduleCount += 1; scheduled = callback; return { unref() {} }; },
      cancelTimeout: () => undefined,
      resolveProjectBinding: async bindingId => {
        calls.push(`resolve:${bindingId}`);
        if (bindingId === 'bad-binding') throw Object.assign(new Error('目录不可用'), { code: 'PROJECT_BINDING_UNAVAILABLE' });
        return { path: root };
      },
      scanProject: async () => scanResult('a'.repeat(64)),
    });
    const downstream = await service.create({ projectId: 'p', bindingId: 'good-binding', name: '下游检查', schedule: { kind: 'interval', intervalMinutes: 60 } });
    const failing = await service.create({ projectId: 'p', bindingId: 'bad-binding', name: '前置检查', schedule: { kind: 'interval', intervalMinutes: 60 } });
    clock = 60 * 60_000;
    scheduled();
    let failedRun, blockedRun;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      failedRun = (await service.listRuns(failing.id))[0];
      blockedRun = (await service.listRuns(downstream.id))[0];
      if (failedRun?.state === 'failed' && blockedRun?.error?.code === 'PROJECT_INSPECTION_PREVIOUS_TASK_FAILED' && scheduleCount === 3) break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(failedRun.state, 'failed');
    assert.equal(blockedRun.state, 'failed');
    assert.equal(blockedRun.blockedByRunId, failedRun.id);
    assert.equal(blockedRun.error.code, 'PROJECT_INSPECTION_PREVIOUS_TASK_FAILED');
    assert.deepEqual(calls, ['resolve:bad-binding']);
    assert.equal(scheduleCount, 3, 'create/create/final workflow planning; no timer is armed between workflow steps');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('starts the next due workflow task only after the previous task completes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-inspection-'));
  try {
    let clock = 0, scheduled, activeScans = 0, maximumActiveScans = 0;
    const calls = Array();
    const service = createProjectInspectionService({
      stateFile: join(root, 'state.json'),
      now: () => clock,
      scheduleTimeout: callback => { scheduled = callback; return { unref() {} }; },
      cancelTimeout: () => undefined,
      resolveProjectBinding: async bindingId => ({ path: bindingId }),
      scanProject: async path => {
        calls.push(path); activeScans += 1; maximumActiveScans = Math.max(maximumActiveScans, activeScans);
        await new Promise(resolve => setTimeout(resolve, 5));
        activeScans -= 1; return scanResult(path.padEnd(64, 'a').slice(0, 64));
      },
    });
    const third = await service.create({ projectId: 'p', bindingId: 'third', name: '第三项', schedule: { kind: 'interval', intervalMinutes: 60 } });
    const second = await service.create({ projectId: 'p', bindingId: 'second', name: '第二项', schedule: { kind: 'interval', intervalMinutes: 60 } });
    const first = await service.create({ projectId: 'p', bindingId: 'first', name: '第一项', schedule: { kind: 'interval', intervalMinutes: 60 } });
    const scheduledAt = third.nextRunAt;
    await service.update(third.id, { workflowPosition: 0 });
    assert.deepEqual((await service.listTasks('p')).map(task => [task.name, task.workflowOrder]), [['第三项', 0], ['第一项', 1], ['第二项', 2]]);
    assert.equal((await service.listTasks('p'))[0].nextRunAt, scheduledAt, 'reordering must not postpone the scheduled run');
    clock = 60 * 60_000; scheduled();
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if ((await service.listRuns(second.id))[0]?.state === 'passed') break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.deepEqual(calls, ['third', 'first', 'second']);
    assert.equal(maximumActiveScans, 1);
    assert.equal((await service.listRuns(first.id))[0].state, 'passed');
    assert.equal((await service.listRuns(second.id))[0].state, 'passed');
    await new Promise(resolve => setTimeout(resolve, 50));
  } finally { await rm(root, { recursive: true, force: true }); }
});

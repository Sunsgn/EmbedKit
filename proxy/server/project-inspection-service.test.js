import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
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
      if (failedRun?.state === 'failed' && blockedRun?.error?.code === 'PROJECT_INSPECTION_PREVIOUS_TASK_FAILED') break;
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
    clock = 60 * 60_000; scheduled();
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if ((await service.listRuns(third.id))[0]?.state === 'passed') break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.deepEqual(calls, ['first', 'second', 'third']);
    assert.equal(maximumActiveScans, 1);
    assert.equal((await service.listRuns(first.id))[0].state, 'passed');
    assert.equal((await service.listRuns(second.id))[0].state, 'passed');
  } finally { await rm(root, { recursive: true, force: true }); }
});

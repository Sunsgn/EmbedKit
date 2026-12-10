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

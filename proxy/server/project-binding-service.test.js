import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createProjectBindingService } from './project-binding-service.js';

test('project bindings survive service restart and resolve without another picker', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-binding-'));
  try {
    const project = join(root, 'firmware'), stateFile = join(root, 'state', 'bindings.json');
    await mkdir(project);
    const created = await createProjectBindingService({ stateFile }).create(project);
    assert.equal(created.displayName, 'firmware');
    const restored = await createProjectBindingService({ stateFile }).resolve(created.bindingId);
    assert.equal(restored.binding.bindingId, created.bindingId);
    assert.equal(restored.path, project);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('migrates launch-directory binding state to the stable Agent data file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-binding-'));
  try {
    const project = join(root, 'firmware');
    const legacyStateFile = join(root, 'old-launch-directory', '.embedkit-state', 'project-bindings.json');
    const stableStateFile = join(root, 'agent-data', 'project-bindings.json');
    await mkdir(project);
    const created = await createProjectBindingService({ stateFile: legacyStateFile }).create(project);

    const migrated = await createProjectBindingService({ stateFile: stableStateFile, legacyStateFiles: [legacyStateFile] }).resolve(created.bindingId);
    assert.equal(migrated.path, project);
    assert.equal(JSON.parse(await readFile(stableStateFile, 'utf8')).bindings[0].bindingId, created.bindingId);

    const restarted = await createProjectBindingService({ stateFile: stableStateFile }).resolve(created.bindingId);
    assert.equal(restarted.path, project);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('reauthorizing the same directory preserves independent bindings after restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-binding-'));
  try {
    const project = join(root, 'firmware'), stateFile = join(root, 'bindings.json');
    await mkdir(project);
    const service = createProjectBindingService({ stateFile });
    const first = await service.create(project);
    const second = await service.create(project);
    const restarted = createProjectBindingService({ stateFile });
    assert.equal((await restarted.resolve(first.bindingId)).path, project);
    assert.equal(await restarted.revoke(second.bindingId), true);
    assert.equal((await createProjectBindingService({ stateFile }).resolve(first.bindingId)).path, project);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('project bindings reject missing or moved roots and can be revoked', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-binding-'));
  try {
    const project = join(root, 'firmware'), moved = join(root, 'moved'), stateFile = join(root, 'bindings.json');
    await mkdir(project);
    const service = createProjectBindingService({ stateFile }), created = await service.create(project);
    await rename(project, moved);
    await assert.rejects(service.resolve(created.bindingId), error => error.code === 'PROJECT_BINDING_UNAVAILABLE');
    assert.equal(await service.revoke(created.bindingId), true);
    await assert.rejects(service.resolve(created.bindingId), error => error.code === 'PROJECT_BINDING_MISSING');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('retries transient Windows replacement failures and removes the temporary file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-binding-'));
  try {
    const project = join(root, 'firmware'), stateFile = join(root, 'state', 'bindings.json'), delays = Array(); let attempts = 0;
    await mkdir(project);
    const renameFile = async (source, target) => { attempts += 1; if (attempts < 3) throw Object.assign(new Error('temporarily locked'), { code: 'EPERM' }); await rename(source, target); };
    const service = createProjectBindingService({ stateFile, renameFile, retryWait: async delay => { delays.push(delay); } });
    const created = await service.create(project);
    assert.equal(created.displayName, 'firmware'); assert.equal(attempts, 3); assert.deepEqual(delays, [25, 50]);
    assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).bindings.length, 1);
    assert.deepEqual(await readdir(dirname(stateFile)), ['bindings.json']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('serializes concurrent project binding state replacements', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-binding-'));
  try {
    const first = join(root, 'first'), second = join(root, 'second'), stateFile = join(root, 'state', 'bindings.json'); let activeRenames = 0, maximumRenames = 0;
    await mkdir(first); await mkdir(second);
    const renameFile = async (source, target) => { activeRenames += 1; maximumRenames = Math.max(maximumRenames, activeRenames); await new Promise(resolve => setImmediate(resolve)); try { await rename(source, target); } finally { activeRenames -= 1; } };
    const service = createProjectBindingService({ stateFile, renameFile });
    await Promise.all([service.create(first), service.create(second)]);
    assert.equal(maximumRenames, 1); assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).bindings.length, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('shares one cold state load across concurrent binding resolutions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-binding-'));
  try {
    const project = join(root, 'firmware'), stateFile = join(root, 'state', 'bindings.json');
    await mkdir(project);
    const created = await createProjectBindingService({ stateFile }).create(project);
    const restored = createProjectBindingService({ stateFile });
    const results = await Promise.all(Array.from({ length: 16 }, () => restored.resolve(created.bindingId)));
    assert.equal(results.length, 16); assert.ok(results.every(result => result.path === project));
  } finally { await rm(root, { recursive: true, force: true }); }
});

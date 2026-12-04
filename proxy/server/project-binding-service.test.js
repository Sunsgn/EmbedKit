import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { createEngineeringProject } from '../types/product';
import { deleteEngineeringProject, listEngineeringProjects, saveEngineeringProject, updateEngineeringProject } from './productStorage';

it('updates the latest project record without recreating a deleted project', async () => {
  const project = createEngineeringProject('Firmware');
  await saveEngineeringProject(project);
  await saveEngineeringProject({ ...project, description: 'Concurrent edit' });
  await updateEngineeringProject(project.id, current => ({ ...current, pathStatus: 'available' }));
  expect(await listEngineeringProjects()).toMatchObject([{ id: project.id, description: 'Concurrent edit', pathStatus: 'available' }]);
  await deleteEngineeringProject(project.id);
  await expect(updateEngineeringProject(project.id, () => project)).resolves.toBeUndefined();
  expect(await listEngineeringProjects()).toHaveLength(0);
});

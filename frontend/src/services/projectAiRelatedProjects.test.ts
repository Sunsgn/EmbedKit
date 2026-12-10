import { beforeEach, describe, expect, it } from 'vitest';
import { deleteProjectAiLinkedPath, loadProjectAiLinkedPaths, loadProjectAiRelatedProjectIds, MAX_AI_RELATED_PROJECTS, saveProjectAiLinkedPath, saveProjectAiRelatedProjectIds } from './projectAiRelatedProjects';

describe('project AI related project persistence', () => {
  beforeEach(() => localStorage.clear());

  it('stores stable project IDs with a version and bounded unique entries', () => {
    const ids = saveProjectAiRelatedProjectIds('main', ['a', 'a', 'main', 'b', 'c', 'd', 'e']);
    expect(ids).toEqual(['a', 'b', 'c', 'd']);
    expect(ids).toHaveLength(MAX_AI_RELATED_PROJECTS);
    expect(loadProjectAiRelatedProjectIds('main')).toEqual(ids);
    expect(JSON.parse(localStorage.getItem('embedkit.project-ai-related-projects') || '{}')).toMatchObject({ schemaVersion: 2 });
  });

  it('migrates version 1 selections and degrades damaged or unknown versions', () => {
    localStorage.setItem('embedkit.project-ai-related-projects', JSON.stringify({ schemaVersion: 1, entries: [{ projectId: 'main', relatedProjectIds: ['a'], updatedAt: '2026-12-10T00:00:00.000Z' }] }));
    expect(loadProjectAiRelatedProjectIds('main')).toEqual(['a']);
    localStorage.setItem('embedkit.project-ai-related-projects', '{bad');
    expect(loadProjectAiRelatedProjectIds('main')).toEqual(Array());
    localStorage.setItem('embedkit.project-ai-related-projects', JSON.stringify({ schemaVersion: 99, entries: [{ projectId: 'main', relatedProjectIds: ['a'] }] }));
    expect(loadProjectAiRelatedProjectIds('main')).toEqual(Array());
  });

  it('stores, selects and removes a local path that is not a system project', () => {
    const linked = saveProjectAiLinkedPath('main', { name: 'shared-drivers', path: 'D:\\work\\shared-drivers', bindingId: 'binding-local', verifiedAt: '2026-12-10T00:00:00.000Z' });
    expect(linked.id).toMatch(/^local-path:/);
    expect(loadProjectAiLinkedPaths('main')).toEqual([linked]);
    expect(saveProjectAiRelatedProjectIds('main', [linked.id])).toEqual([linked.id]);
    deleteProjectAiLinkedPath('main', linked.id);
    expect(loadProjectAiLinkedPaths('main')).toEqual(Array());
    expect(loadProjectAiRelatedProjectIds('main')).toEqual(Array());
  });

  it('drops forged local path selections without a corresponding authorized link', () => {
    expect(saveProjectAiRelatedProjectIds('main', ['local-path:missing', 'system-project'])).toEqual(['system-project']);
  });
});

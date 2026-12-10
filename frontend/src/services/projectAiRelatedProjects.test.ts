import { beforeEach, describe, expect, it } from 'vitest';
import { loadProjectAiRelatedProjectIds, MAX_AI_RELATED_PROJECTS, saveProjectAiRelatedProjectIds } from './projectAiRelatedProjects';

describe('project AI related project persistence', () => {
  beforeEach(() => localStorage.clear());

  it('stores stable project IDs with a version and bounded unique entries', () => {
    const ids = saveProjectAiRelatedProjectIds('main', ['a', 'a', 'main', 'b', 'c', 'd', 'e']);
    expect(ids).toEqual(['a', 'b', 'c', 'd']);
    expect(ids).toHaveLength(MAX_AI_RELATED_PROJECTS);
    expect(loadProjectAiRelatedProjectIds('main')).toEqual(ids);
    expect(JSON.parse(localStorage.getItem('embedkit.project-ai-related-projects') || '{}')).toMatchObject({ schemaVersion: 1 });
  });

  it('degrades damaged and unknown-version data to an empty selection', () => {
    localStorage.setItem('embedkit.project-ai-related-projects', '{bad');
    expect(loadProjectAiRelatedProjectIds('main')).toEqual(Array());
    localStorage.setItem('embedkit.project-ai-related-projects', JSON.stringify({ schemaVersion: 2, entries: [{ projectId: 'main', relatedProjectIds: ['a'] }] }));
    expect(loadProjectAiRelatedProjectIds('main')).toEqual(Array());
  });
});

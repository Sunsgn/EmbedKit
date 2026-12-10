const STORAGE_KEY = 'embedkit.project-ai-related-projects';
const MAX_PROJECTS = 500;
export const MAX_AI_RELATED_PROJECTS = 4;

interface StoredRelatedProjects {
  schemaVersion: 1
  entries: Array<{ projectId: string; relatedProjectIds: Array<string>; updatedAt: string }>
}

function read(storage: Storage = localStorage): StoredRelatedProjects['entries'] {
  try {
    const value = JSON.parse(storage.getItem(STORAGE_KEY) || 'null') as Partial<StoredRelatedProjects> | null;
    if (value?.schemaVersion !== 1 || !Array.isArray(value.entries)) return Array();
    return value.entries.filter(entry => entry && typeof entry.projectId === 'string' && Array.isArray(entry.relatedProjectIds) && typeof entry.updatedAt === 'string').map(entry => ({
      projectId: entry.projectId,
      relatedProjectIds: [...new Set(entry.relatedProjectIds.filter((id): id is string => typeof id === 'string' && Boolean(id) && id !== entry.projectId))].slice(0, MAX_AI_RELATED_PROJECTS),
      updatedAt: entry.updatedAt,
    })).slice(0, MAX_PROJECTS);
  } catch { return Array(); }
}

export function loadProjectAiRelatedProjectIds(projectId: string, storage: Storage = localStorage) {
  return read(storage).find(entry => entry.projectId === projectId)?.relatedProjectIds ?? Array<string>();
}

export function saveProjectAiRelatedProjectIds(projectId: string, relatedProjectIds: Array<string>, storage: Storage = localStorage) {
  const ids = [...new Set(relatedProjectIds.filter(id => id && id !== projectId))].slice(0, MAX_AI_RELATED_PROJECTS);
  const entries = read(storage).filter(entry => entry.projectId !== projectId);
  const value: StoredRelatedProjects = { schemaVersion: 1, entries: [{ projectId, relatedProjectIds: ids, updatedAt: new Date().toISOString() }, ...entries].slice(0, MAX_PROJECTS) };
  storage.setItem(STORAGE_KEY, JSON.stringify(value));
  return ids;
}

const STORAGE_KEY = 'embedkit.project-ai-related-projects';
const MAX_PROJECTS = 500;
const MAX_LINKED_PATHS = 12;
export const MAX_AI_RELATED_PROJECTS = 4;

export interface ProjectAiLinkedPath {
  id: string
  name: string
  path: string
  bindingId: string
  verifiedAt: string
}

interface StoredRelatedProjects {
  schemaVersion: 2
  entries: Array<{ projectId: string; relatedProjectIds: Array<string>; linkedPaths: Array<ProjectAiLinkedPath>; updatedAt: string }>
}

const text = (value: unknown, maxLength: number) => typeof value === 'string' && value.length > 0 && value.length <= maxLength ? value : '';

function linkedPath(value: unknown): ProjectAiLinkedPath | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Partial<ProjectAiLinkedPath>;
  const id = text(item.id, 200), name = text(item.name, 200), path = text(item.path, 4096), bindingId = text(item.bindingId, 200), verifiedAt = text(item.verifiedAt, 80);
  return id && name && path && bindingId && verifiedAt ? { id, name, path, bindingId, verifiedAt } : null;
}

function read(storage: Storage = localStorage): StoredRelatedProjects['entries'] {
  try {
    const value = JSON.parse(storage.getItem(STORAGE_KEY) || 'null') as { schemaVersion?: unknown; entries?: unknown } | null;
    if ((value?.schemaVersion !== 1 && value?.schemaVersion !== 2) || !Array.isArray(value.entries)) return Array();
    return value.entries.flatMap(raw => {
      if (!raw || typeof raw !== 'object') return Array<StoredRelatedProjects['entries'][number]>();
      const entry = raw as { projectId?: unknown; relatedProjectIds?: unknown; linkedPaths?: unknown; updatedAt?: unknown };
      const projectId = text(entry.projectId, 200), updatedAt = text(entry.updatedAt, 80);
      if (!projectId || !updatedAt || !Array.isArray(entry.relatedProjectIds)) return Array<StoredRelatedProjects['entries'][number]>();
      const linkedPaths = Array.isArray(entry.linkedPaths) ? entry.linkedPaths.map(linkedPath).filter((item): item is ProjectAiLinkedPath => Boolean(item)).filter((item, index, items) => items.findIndex(candidate => candidate.id === item.id) === index).slice(0, MAX_LINKED_PATHS) : Array<ProjectAiLinkedPath>();
      const allowedIds = new Set(linkedPaths.map(item => item.id));
      const relatedProjectIds = [...new Set(entry.relatedProjectIds.filter((id): id is string => typeof id === 'string' && Boolean(id) && id !== projectId && (!id.startsWith('local-path:') || allowedIds.has(id))))].slice(0, MAX_AI_RELATED_PROJECTS);
      return [{ projectId, relatedProjectIds, linkedPaths, updatedAt }];
    }).slice(0, MAX_PROJECTS);
  } catch { return Array(); }
}

function writeEntry(projectId: string, update: (entry: StoredRelatedProjects['entries'][number]) => StoredRelatedProjects['entries'][number], storage: Storage) {
  const entries = read(storage), current = entries.find(entry => entry.projectId === projectId) ?? { projectId, relatedProjectIds: Array<string>(), linkedPaths: Array<ProjectAiLinkedPath>(), updatedAt: new Date().toISOString() };
  const value: StoredRelatedProjects = { schemaVersion: 2, entries: [update(current), ...entries.filter(entry => entry.projectId !== projectId)].slice(0, MAX_PROJECTS) };
  storage.setItem(STORAGE_KEY, JSON.stringify(value));
}

export function loadProjectAiRelatedProjectIds(projectId: string, storage: Storage = localStorage) {
  return read(storage).find(entry => entry.projectId === projectId)?.relatedProjectIds ?? Array<string>();
}

export function loadProjectAiLinkedPaths(projectId: string, storage: Storage = localStorage) {
  return read(storage).find(entry => entry.projectId === projectId)?.linkedPaths ?? Array<ProjectAiLinkedPath>();
}

export function saveProjectAiRelatedProjectIds(projectId: string, relatedProjectIds: Array<string>, storage: Storage = localStorage) {
  let ids = Array<string>();
  writeEntry(projectId, entry => {
    const linkedIds = new Set(entry.linkedPaths.map(item => item.id));
    ids = [...new Set(relatedProjectIds.filter(id => id && id !== projectId && (!id.startsWith('local-path:') || linkedIds.has(id))))].slice(0, MAX_AI_RELATED_PROJECTS);
    return { ...entry, relatedProjectIds: ids, updatedAt: new Date().toISOString() };
  }, storage);
  return ids;
}

export function saveProjectAiLinkedPath(projectId: string, path: Omit<ProjectAiLinkedPath, 'id'> & { id?: string }, storage: Storage = localStorage) {
  const saved: ProjectAiLinkedPath = { ...path, id: path.id || `local-path:${crypto.randomUUID()}` };
  if (!linkedPath(saved)) throw new Error('其他项目路径记录无效');
  writeEntry(projectId, entry => ({ ...entry, linkedPaths: [saved, ...entry.linkedPaths.filter(item => item.id !== saved.id && item.path !== saved.path)].slice(0, MAX_LINKED_PATHS), updatedAt: new Date().toISOString() }), storage);
  return saved;
}

export function deleteProjectAiLinkedPath(projectId: string, linkedPathId: string, storage: Storage = localStorage) {
  writeEntry(projectId, entry => ({ ...entry, relatedProjectIds: entry.relatedProjectIds.filter(id => id !== linkedPathId), linkedPaths: entry.linkedPaths.filter(item => item.id !== linkedPathId), updatedAt: new Date().toISOString() }), storage);
}

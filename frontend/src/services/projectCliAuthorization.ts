import { closeAiCliSession, type AiCliSession } from './aiCli';

const KEY = 'embedkit.project-cli-authorizations';
export interface ProjectCliAuthorization { projectId: string; selectionId: string; path: string; expiresAt: string }
function read(storage: Storage = sessionStorage): ProjectCliAuthorization[] { try { const value = JSON.parse(storage.getItem(KEY) || '[]'); return Array.isArray(value) ? value.filter(item => item && typeof item.projectId === 'string' && typeof item.selectionId === 'string' && typeof item.path === 'string' && typeof item.expiresAt === 'string') : []; } catch { return []; } }
export function getProjectCliAuthorization(projectId: string, storage: Storage = sessionStorage) { const item = read(storage).find(value => value.projectId === projectId); return item && Date.parse(item.expiresAt) > Date.now() ? item : null; }
export function saveProjectCliAuthorization(value: ProjectCliAuthorization, storage: Storage = sessionStorage) { storage.setItem(KEY, JSON.stringify([value, ...read(storage).filter(item => item.projectId !== value.projectId)].slice(0, 20))); }
export function clearProjectCliAuthorization(projectId: string, storage: Storage = sessionStorage) { storage.setItem(KEY, JSON.stringify(read(storage).filter(item => item.projectId !== projectId))); }

type StoredCliSession = { schemaVersion: 1; sessionId: string; toolId: string; seenTurnCount: number };
const storedSessionKey = (projectId: string) => `embedkit.project-cli-session.v1:${projectId}`;
export const loadStoredSession = (projectId: string): StoredCliSession | null => { try { const value = JSON.parse(sessionStorage.getItem(storedSessionKey(projectId)) || 'null') as Partial<StoredCliSession> | null; return value?.schemaVersion === 1 && typeof value.sessionId === 'string' && typeof value.toolId === 'string' && Number.isInteger(value.seenTurnCount) && Number(value.seenTurnCount) >= 0 ? value as StoredCliSession : null; } catch { return null; } };
export const saveStoredSession = (projectId: string, value: AiCliSession, seenTurnCount = value.turnCount) => { try { sessionStorage.setItem(storedSessionKey(projectId), JSON.stringify({ schemaVersion: 1, sessionId: value.id, toolId: value.toolId, seenTurnCount } satisfies StoredCliSession)); } catch { /* session recovery is best effort */ } };
export const clearStoredSession = (projectId: string) => { try { sessionStorage.removeItem(storedSessionKey(projectId)); } catch { /* unavailable storage */ } };
export function closeStoredProjectCliSession(projectId: string) {
  const stored = loadStoredSession(projectId);
  clearStoredSession(projectId);
  if (stored) void closeAiCliSession(stored.sessionId).catch(() => undefined);
}

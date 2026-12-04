import { agentRequest } from './agentClient';
import { agentPaths } from '../application/agent/routes';

export interface AiCliTool { id: string; name: string; available: boolean; version: string }
export interface AiCliSession { id: string; toolId: string; toolName: string; state: 'ready' | 'running'; createdAt: string; updatedAt: string; expiresAt: string; turnCount: number }
export const listAiCliTools = () => agentRequest<{ schemaVersion: 1; tools: AiCliTool[] }>(agentPaths.aiCliTools);
export const createAiCliSession = (toolId: string, directorySelectionId = '', sourceSessionId = '', projectBindingId = '') => agentRequest<AiCliSession>(agentPaths.aiCliSessions, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ toolId, directorySelectionId, sourceSessionId, projectBindingId }) }, 20_000);
export const sendAiCliMessage = (sessionId: string, prompt: string) => agentRequest<{ schemaVersion: 1; session: AiCliSession; message: { role: 'assistant'; content: string } }>(agentPaths.aiCliMessage(sessionId), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt }) }, 310_000);
export const cancelAiCliMessage = (sessionId: string) => agentRequest<{ cancelled: boolean }>(agentPaths.aiCliMessage(sessionId), { method: 'DELETE' });
export const closeAiCliSession = (sessionId: string) => agentRequest<{ closed: boolean }>(agentPaths.aiCliSession(sessionId), { method: 'DELETE' });

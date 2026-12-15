import { agentRequest, requestAgentRoute } from './agentClient';
import { agentPaths } from '../application/agent/routes';
import { AGENT_ROUTES, AI_CLI_PROMPT_MAX_CHARS } from '../../../contracts/agent-api.js';

export { AI_CLI_PROMPT_MAX_CHARS };

export interface AiCliCredentialProvider { id: string; name: string; environmentVariable: string; state: 'configured' | 'missing'; source: string; fingerprint?: string }
export interface AiCliCredentialStatus { state: 'configured' | 'cli-managed' | 'missing' | 'unknown'; method: 'api-key' | 'login' | 'unknown'; source: string; account?: string; fingerprint?: string; configurable: boolean; environmentVariable?: string; providers?: Array<AiCliCredentialProvider> }
export interface AiCliTool { id: string; name: string; available: boolean; version: string; officialAuth?: boolean; configuredModel?: string; availableModels?: Array<string>; modelCatalogSource?: 'local-cache'; customProvider?: boolean; credential?: AiCliCredentialStatus }
export interface AiCliModelDiscovery { schemaVersion: 1; toolId: string; command: string; models: Array<string>; stdout: string; executedAt: string; truncated: boolean }
export interface AiCliAuthStatus { schemaVersion: 1; toolId: string; command: string; stdout: string; exitCode: number; executedAt: string }
export interface AiCliAuthLaunch { schemaVersion: 1; toolId: string; command: string; launchedAt: string }
export type AiCliAccessMode = 'read-only' | 'workspace-write' | 'elevated';
export interface AiCliActivity { phase: string; startedAt: string; lastOutputAt: string; outputBytes: number; preview?: string }
export interface AiCliSession { id: string; toolId: string; toolName: string; model?: string; actualModel?: string; state: 'ready' | 'running'; createdAt: string; updatedAt: string; expiresAt: string; turnCount: number; accessMode?: AiCliAccessMode; constraintsPath?: string; cwd?: string; execution?: { transport: 'local-agent-cli'; interactive: false; approvalPolicy: 'never'; sandbox: string }; additionalDirectoryCount?: number; activity?: AiCliActivity; lastMessage?: { role: 'assistant'; content: string } }
export interface AiCliImage { mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; dataUrl: string }
export const listAiCliTools = () => agentRequest<{ schemaVersion: 1; tools: Array<AiCliTool> }>(agentPaths.aiCliTools);
export const discoverAiCliModels = (toolId: string) => agentRequest<AiCliModelDiscovery>(agentPaths.aiCliModels(toolId), { method: 'POST' });
export const inspectAiCliAuth = (toolId: string) => agentRequest<AiCliAuthStatus>(agentPaths.aiCliAuthStatus(toolId), { method: 'POST' });
export const launchAiCliAuth = (toolId: string) => agentRequest<AiCliAuthLaunch>(agentPaths.aiCliAuthLogin(toolId), { method: 'POST' });
export const configureAiCliCredential = (toolId: string, providerId: string, apiKey: string) => agentRequest<{ schemaVersion: 1; toolId: string; providerId: string; credential: AiCliCredentialStatus }>(agentPaths.aiCliCredential(toolId), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ providerId, apiKey }) });
export const createAiCliSession = (toolId: string, directorySelectionId = '', sourceSessionId = '', projectBindingId = '', model = '', additionalProjectBindingIds: Array<string> = Array()) => agentRequest<AiCliSession>(agentPaths.aiCliSessions, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ toolId, directorySelectionId, sourceSessionId, projectBindingId, model, additionalProjectBindingIds }) }, 20_000);
export const getAiCliSession = (sessionId: string) => agentRequest<AiCliSession>(agentPaths.aiCliSession(sessionId));
export const sendAiCliMessage = (sessionId: string, prompt: string, idleTimeoutMs?: number, accessMode?: AiCliAccessMode, images: Array<AiCliImage> = Array()) => requestAgentRoute<{ schemaVersion: 1; session: AiCliSession; message: { role: 'assistant'; content: string } }>({ ...AGENT_ROUTES.aiCliMessage, path: agentPaths.aiCliMessage(sessionId) }, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, ...(images.length ? { images } : {}), ...(idleTimeoutMs === undefined ? {} : { idleTimeoutMs }), ...(accessMode === undefined ? {} : { accessMode }) }) });
export const cancelAiCliMessage = (sessionId: string) => agentRequest<{ cancelled: boolean }>(agentPaths.aiCliMessage(sessionId), { method: 'DELETE' });
export const closeAiCliSession = (sessionId: string) => agentRequest<{ closed: boolean }>(agentPaths.aiCliSession(sessionId), { method: 'DELETE' });

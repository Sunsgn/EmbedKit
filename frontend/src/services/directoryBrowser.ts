import { AGENT_ROUTES } from '../../../contracts/agent-api.js'
import { agentPaths } from '../application/agent/routes'
import { requestAgentRoute } from './agentClient'

export interface DirectoryBrowserNode { nodeId: string; name: string; displayPath: string; parentNodeId: string | null }
export interface DirectoryBrowserSession { schemaVersion: 1; sessionId: string; expiresAt: string; roots: DirectoryBrowserNode[]; initialNode?: DirectoryBrowserNode | null }
export interface DirectoryBrowserListing { schemaVersion: 1; current: DirectoryBrowserNode; directories: DirectoryBrowserNode[]; truncated: boolean; maxEntries: number }
export interface DirectoryBrowserSelection { cancelled: false; kind: 'directory'; path: string; displayPath: string; name: string; selectionId: string; modifiedAt: string; expiresAt: string }

export function startDirectoryBrowser(bindingId?: string) { return requestAgentRoute<DirectoryBrowserSession>(AGENT_ROUTES.directoryBrowserStart, { method: 'POST', body: JSON.stringify({ bindingId }) }) }
export function listDirectoryNode(nodeId: string) { return requestAgentRoute<DirectoryBrowserListing>({ ...AGENT_ROUTES.directoryBrowserNode, path: agentPaths.directoryBrowserNode(nodeId) }) }
export function createDirectoryNode(nodeId: string, name: string) { return requestAgentRoute<DirectoryBrowserNode>({ ...AGENT_ROUTES.directoryBrowserCreate, path: agentPaths.directoryBrowserCreate(nodeId) }, { method: 'POST', body: JSON.stringify({ name }) }) }
export function selectDirectoryNode(nodeId: string) { return requestAgentRoute<DirectoryBrowserSelection>({ ...AGENT_ROUTES.directoryBrowserSelect, path: agentPaths.directoryBrowserSelect(nodeId) }, { method: 'POST' }) }
export function closeDirectoryBrowser(sessionId: string) { return requestAgentRoute<{ closed: boolean }>({ ...AGENT_ROUTES.directoryBrowserClose, path: agentPaths.directoryBrowserClose(sessionId) }, { method: 'DELETE' }) }

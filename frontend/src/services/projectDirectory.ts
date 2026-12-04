import { AGENT_ROUTES } from '../../../contracts/agent-api.js'
import { agentPaths } from '../application/agent/routes'
import { requestAgentRoute } from './agentClient'

export interface CreatedProjectDirectory {
  schemaVersion: 1
  operationId: string
  selectionId?: string
  expiresAt?: string
  name: string
  path: string
  createdAt: string
}

export function createProjectDirectory(parentSelectionId: string, name: string) {
  return requestAgentRoute<CreatedProjectDirectory>(AGENT_ROUTES.projectDirectoryCreate, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ parentSelectionId, name }),
  })
}

export function rollbackProjectDirectory(operationId: string) {
  return requestAgentRoute<{ rolledBack: boolean }>({ ...AGENT_ROUTES.projectDirectoryRollback, path: agentPaths.projectDirectoryRollback(operationId) }, { method: 'DELETE' })
}

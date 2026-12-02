import { AGENT_ROUTES } from '../../../contracts/agent-api.js'
import { agentPaths } from '../application/agent/routes'
import { requestAgentRoute } from './agentClient'

export interface ProjectConstraintInstallation {
  schemaVersion: 1
  operationId: string
  packageDigest: string
  installedAt: string
  createdFiles: number
  updatedEntries: number
  unchangedFiles: number
}

export function installProjectConstraints(selectionId: string) {
  return requestAgentRoute<ProjectConstraintInstallation>(AGENT_ROUTES.projectConstraintInstall, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selectionId }),
  })
}

export function rollbackProjectConstraints(operationId: string) {
  return requestAgentRoute<{ rolledBack: boolean }>({ ...AGENT_ROUTES.projectConstraintRollback, path: agentPaths.projectConstraintRollback(operationId) }, { method: 'DELETE' })
}

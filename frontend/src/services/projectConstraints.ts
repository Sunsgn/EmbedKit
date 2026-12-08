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

export interface ProjectConstraintAdapterCatalog {
  schema: 'embedkit.constraint-adapter-catalog'
  schemaVersion: 1
  adapters: Array<{ id: string; adapterVersion: number; client: string; displayName: string; kind: string; targetPaths: string[]; verification: { status: string; boundary: string } }>
}

export interface ProjectConstraintPlanAction {
  actionId: string
  operation: 'create' | 'update'
  path: string
  owner: 'package-managed' | 'project-owned'
  adapterId: string
  before: { exists: boolean; sha256?: string; byteLength?: number }
  after: { sha256: string; byteLength: number }
  preview: { encoding: 'utf-8'; rendering: 'complete-target' | 'append-managed-block'; content: string }
}

export interface ProjectConstraintPlan {
  schema: 'embedkit.constraint-integration-plan'
  schemaVersion: 1
  planId: string
  planDigest: string
  createdAt: string
  expiresAt: string
  status: 'awaiting-approval' | 'blocked'
  canApprove: boolean
  summary: { targets: number; actions: number; creates: number; updates: number; unchanged: number; previewBytes: number; blocking: number }
  actions: ProjectConstraintPlanAction[]
  blockingItems?: Array<{ path: string; governanceStatus: string; issueCodes: string[] }>
}

export function listProjectConstraintAdapters() {
  return requestAgentRoute<ProjectConstraintAdapterCatalog>(AGENT_ROUTES.projectConstraintAdapters)
}

export function createProjectConstraintPlan(auditId: string, adapterIds: string[]) {
  return requestAgentRoute<ProjectConstraintPlan>(AGENT_ROUTES.projectConstraintPlans, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ auditId, adapterIds }),
  })
}

export function getProjectConstraintPlan(planId: string) {
  return requestAgentRoute<ProjectConstraintPlan>({ ...AGENT_ROUTES.projectConstraintPlan, path: agentPaths.projectConstraintPlan(planId) })
}

export function installProjectConstraints(selectionId: string) {
  return requestAgentRoute<ProjectConstraintInstallation>(AGENT_ROUTES.projectConstraintInstall, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selectionId }),
  })
}

export function rollbackProjectConstraints(operationId: string) {
  return requestAgentRoute<{ rolledBack: boolean }>({ ...AGENT_ROUTES.projectConstraintRollback, path: agentPaths.projectConstraintRollback(operationId) }, { method: 'DELETE' })
}

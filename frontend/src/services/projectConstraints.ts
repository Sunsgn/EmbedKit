import { AGENT_ROUTES } from '../../../contracts/agent-api.js'
import { agentPaths } from '../application/agent/routes'
import { requestAgentRoute } from './agentClient'

export interface ProjectConstraintInstallation {
  schemaVersion: 1
  operationId: string
  packageDigest: string
  installedAt: string
  mode?: 'entry-only' | 'general' | 'embedded'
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

export interface ProjectConstraintApproval {
  schema: 'embedkit.constraint-approval'
  schemaVersion: 1
  approvalId: string
  planId: string
  planDigest: string
  rootIdentity: string
  approvedAt: string
  expiresAt: string
}

export interface ProjectConstraintOperation {
  schema: 'embedkit.constraint-operation'
  schemaVersion: 1
  operationId: string
  planId: string
  planDigest: string
  rootIdentity: string
  idempotencyKey: string
  state: 'preparing' | 'applying' | 'verifying' | 'completed' | 'rolled-back' | 'failed' | 'recovery-required'
  result: 'PASS' | 'FAIL' | 'BLOCKED' | 'NOT_RUN'
  stage: string
  createdAt: string
  updatedAt: string
  completedAt?: string
  rolledBackAt?: string
  summary: { actions: number; applied: number; creates: number; updates: number }
  error?: { code: string; message: string }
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

export function approveProjectConstraintPlan(planId: string, planDigest: string) {
  return requestAgentRoute<ProjectConstraintApproval>({ ...AGENT_ROUTES.projectConstraintApproval, path: agentPaths.projectConstraintApproval(planId) }, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ planDigest }),
  })
}

export function startProjectConstraintOperation(planId: string, approvalId: string, idempotencyKey: string) {
  return requestAgentRoute<ProjectConstraintOperation>(AGENT_ROUTES.projectConstraintOperations, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ planId, approvalId, idempotencyKey }),
  })
}

export function getProjectConstraintOperation(operationId: string) {
  return requestAgentRoute<ProjectConstraintOperation>({ ...AGENT_ROUTES.projectConstraintOperation, path: agentPaths.projectConstraintOperation(operationId) })
}

export function cancelProjectConstraintOperation(operationId: string) {
  return requestAgentRoute<{ cancelled: boolean; state: string }>({ ...AGENT_ROUTES.projectConstraintOperationCancel, path: agentPaths.projectConstraintOperationCancel(operationId) }, { method: 'POST' })
}

export function rollbackConstraintOperation(operationId: string) {
  return requestAgentRoute<ProjectConstraintOperation>({ ...AGENT_ROUTES.projectConstraintOperationRollback, path: agentPaths.projectConstraintOperationRollback(operationId) }, { method: 'POST' })
}

export function listProjectConstraintRecovery() {
  return requestAgentRoute<{ schema: 'embedkit.constraint-recovery-list'; schemaVersion: 1; records: ProjectConstraintOperation; damagedRecords: Array<{ operationId: string; code: 'RECOVERY_RECORD_DAMAGED' }> }>(AGENT_ROUTES.projectConstraintRecovery)
}

export function resolveProjectConstraintRecovery(operationId: string) {
  return requestAgentRoute<ProjectConstraintOperation>({ ...AGENT_ROUTES.projectConstraintRecoveryResolve, path: agentPaths.projectConstraintRecoveryResolve(operationId) }, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'rollback' }),
  })
}

export type ConstraintInstallMode = 'general' | 'embedded'

export function installProjectConstraints(selectionId: string, modeOrEntryOnly: ConstraintInstallMode | boolean = 'embedded') {
  const entryOnly = typeof modeOrEntryOnly === 'boolean' ? modeOrEntryOnly : false
  const mode = typeof modeOrEntryOnly === 'boolean' ? 'embedded' : modeOrEntryOnly
  return requestAgentRoute<ProjectConstraintInstallation>(AGENT_ROUTES.projectConstraintInstall, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selectionId, entryOnly, mode }),
  })
}

export function rollbackProjectConstraints(operationId: string) {
  return requestAgentRoute<{ rolledBack: boolean }>({ ...AGENT_ROUTES.projectConstraintRollback, path: agentPaths.projectConstraintRollback(operationId) }, { method: 'DELETE' })
}

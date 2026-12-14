import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_ROUTES } from '../../../contracts/agent-api.js'
import { requestAgentRoute } from './agentClient'
import { approveProjectConstraintPlan, createProjectConstraintPlan, getProjectConstraintOperation, getProjectConstraintPlan, installProjectConstraints, listProjectConstraintAdapters, resolveProjectConstraintRecovery, rollbackConstraintOperation, rollbackProjectConstraints, startProjectConstraintOperation } from './projectConstraints'

vi.mock('./agentClient', () => ({ requestAgentRoute: vi.fn() }))

describe('project constraint installer client', () => {
  beforeEach(() => vi.clearAllMocks())

  it('installs only through an authorized project selection', async () => {
    vi.mocked(requestAgentRoute).mockResolvedValue({ schemaVersion: 1, operationId: 'op-1', packageDigest: 'a'.repeat(64), installedAt: '2026-12-01T00:00:00.000Z', createdFiles: 67, updatedEntries: 0, unchangedFiles: 0 })
    await installProjectConstraints('selection-1')
    expect(requestAgentRoute).toHaveBeenCalledWith(AGENT_ROUTES.projectConstraintInstall, expect.objectContaining({ method: 'POST', body: JSON.stringify({ selectionId: 'selection-1', entryOnly: false, mode: 'embedded' }) }))
    await installProjectConstraints('selection-1', true)
    expect(requestAgentRoute).toHaveBeenLastCalledWith(AGENT_ROUTES.projectConstraintInstall, expect.objectContaining({ method: 'POST', body: JSON.stringify({ selectionId: 'selection-1', entryOnly: true, mode: 'embedded' }) }))
    await installProjectConstraints('selection-1', 'general')
    expect(requestAgentRoute).toHaveBeenLastCalledWith(AGENT_ROUTES.projectConstraintInstall, expect.objectContaining({ method: 'POST', body: JSON.stringify({ selectionId: 'selection-1', entryOnly: false, mode: 'general' }) }))
  })

  it('rolls back by opaque operation id instead of accepting a path', async () => {
    vi.mocked(requestAgentRoute).mockResolvedValue({ rolledBack: true })
    await rollbackProjectConstraints('op-1')
    expect(requestAgentRoute).toHaveBeenCalledWith(expect.objectContaining({ path: '/api/projects/constraints/installations/op-1' }), { method: 'DELETE' })
  })

  it('lists adapters and creates an immutable plan from opaque audit identifiers', async () => {
    vi.mocked(requestAgentRoute).mockResolvedValue({})
    await listProjectConstraintAdapters()
    expect(requestAgentRoute).toHaveBeenCalledWith(AGENT_ROUTES.projectConstraintAdapters)
    await createProjectConstraintPlan('audit-1', ['codex-project-instructions'])
    expect(requestAgentRoute).toHaveBeenLastCalledWith(AGENT_ROUTES.projectConstraintPlans, expect.objectContaining({ method: 'POST', body: JSON.stringify({ auditId: 'audit-1', adapterIds: ['codex-project-instructions'] }) }))
  })

  it('fetches plans by encoded opaque identifiers', async () => {
    vi.mocked(requestAgentRoute).mockResolvedValue({})
    await getProjectConstraintPlan('plan/id')
    expect(requestAgentRoute).toHaveBeenCalledWith(expect.objectContaining({ path: '/api/projects/constraints/plans/plan%2Fid' }))
  })

  it('binds approval and recoverable operations to opaque identifiers and digests', async () => {
    vi.mocked(requestAgentRoute).mockResolvedValue({})
    await approveProjectConstraintPlan('plan/id', 'a'.repeat(64))
    expect(requestAgentRoute).toHaveBeenLastCalledWith(expect.objectContaining({ path: '/api/projects/constraints/plans/plan%2Fid/approvals' }), expect.objectContaining({ body: JSON.stringify({ planDigest: 'a'.repeat(64) }) }))
    await startProjectConstraintOperation('plan-1', 'approval-1', 'request-key-0001')
    expect(requestAgentRoute).toHaveBeenLastCalledWith(AGENT_ROUTES.projectConstraintOperations, expect.objectContaining({ body: JSON.stringify({ planId: 'plan-1', approvalId: 'approval-1', idempotencyKey: 'request-key-0001' }) }))
    await getProjectConstraintOperation('operation/id')
    expect(requestAgentRoute).toHaveBeenLastCalledWith(expect.objectContaining({ path: '/api/projects/constraints/operations/operation%2Fid' }))
    await rollbackConstraintOperation('operation/id')
    expect(requestAgentRoute).toHaveBeenLastCalledWith(expect.objectContaining({ path: '/api/projects/constraints/operations/operation%2Fid/rollback' }), { method: 'POST' })
    await resolveProjectConstraintRecovery('operation/id')
    expect(requestAgentRoute).toHaveBeenLastCalledWith(expect.objectContaining({ path: '/api/projects/constraints/recovery/operation%2Fid/resolve' }), expect.objectContaining({ body: JSON.stringify({ decision: 'rollback' }) }))
  })
})

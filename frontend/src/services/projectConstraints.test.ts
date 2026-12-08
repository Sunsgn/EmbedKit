import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_ROUTES } from '../../../contracts/agent-api.js'
import { requestAgentRoute } from './agentClient'
import { createProjectConstraintPlan, getProjectConstraintPlan, installProjectConstraints, listProjectConstraintAdapters, rollbackProjectConstraints } from './projectConstraints'

vi.mock('./agentClient', () => ({ requestAgentRoute: vi.fn() }))

describe('project constraint installer client', () => {
  beforeEach(() => vi.clearAllMocks())

  it('installs only through an authorized project selection', async () => {
    vi.mocked(requestAgentRoute).mockResolvedValue({ schemaVersion: 1, operationId: 'op-1', packageDigest: 'a'.repeat(64), installedAt: '2026-12-01T00:00:00.000Z', createdFiles: 67, updatedEntries: 0, unchangedFiles: 0 })
    await installProjectConstraints('selection-1')
    expect(requestAgentRoute).toHaveBeenCalledWith(AGENT_ROUTES.projectConstraintInstall, expect.objectContaining({ method: 'POST', body: JSON.stringify({ selectionId: 'selection-1' }) }))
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
})

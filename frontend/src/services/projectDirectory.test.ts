import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_ROUTES } from '../../../contracts/agent-api.js'
import { requestAgentRoute } from './agentClient'
import { createProjectDirectory, rollbackProjectDirectory } from './projectDirectory'

vi.mock('./agentClient', () => ({ requestAgentRoute: vi.fn() }))

describe('project directory Agent client', () => {
  beforeEach(() => vi.clearAllMocks())

  it('sends only the authorized parent selection and project name', async () => {
    vi.mocked(requestAgentRoute).mockResolvedValue({ schemaVersion: 1, operationId: 'op-1', name: 'demo', path: 'D:\\projects\\demo', createdAt: '2026-12-01T00:00:00.000Z' })
    await expect(createProjectDirectory('selection-1', 'demo')).resolves.toMatchObject({ operationId: 'op-1', name: 'demo' })
    expect(requestAgentRoute).toHaveBeenCalledWith(AGENT_ROUTES.projectDirectoryCreate, expect.objectContaining({ method: 'POST', body: JSON.stringify({ parentSelectionId: 'selection-1', name: 'demo' }) }))
  })

  it('uses the operation id for an empty-directory rollback', async () => {
    vi.mocked(requestAgentRoute).mockResolvedValue({ rolledBack: true })
    await expect(rollbackProjectDirectory('op-1')).resolves.toEqual({ rolledBack: true })
    expect(requestAgentRoute).toHaveBeenCalledWith(expect.objectContaining({ id: AGENT_ROUTES.projectDirectoryRollback.id, path: '/api/projects/directories/op-1' }), { method: 'DELETE' })
  })
})

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_ROUTES } from '../../../contracts/agent-api.js';
import { requestAgentRoute } from './agentClient';
import { getConstraintHubStatus } from './constraintHub';

vi.mock('./agentClient', () => ({ requestAgentRoute: vi.fn() }));

describe('constraint hub client', () => {
  beforeEach(() => vi.clearAllMocks());
  it('uses the shared versioned status route', async () => {
    vi.mocked(requestAgentRoute).mockResolvedValue({ schemaVersion: 1, packageStore: { state: 'ready' } });
    await expect(getConstraintHubStatus()).resolves.toMatchObject({ schemaVersion: 1 });
    expect(requestAgentRoute).toHaveBeenCalledWith(AGENT_ROUTES.constraintHubStatus);
  });
});

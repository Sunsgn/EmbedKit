import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_ROUTES } from '../../../contracts/agent-api.js';
import { sendAiCliMessage } from './aiCli';
import { requestAgentRoute } from './agentClient';

vi.mock('./agentClient', () => ({ agentRequest: vi.fn(), requestAgentRoute: vi.fn() }));

describe('AI CLI agent service', () => {
  beforeEach(() => vi.clearAllMocks());

  it('uses the shared long-running route timeout contract for messages', async () => {
    vi.mocked(requestAgentRoute).mockResolvedValue({ schemaVersion: 1, session: { id: 'session-1', toolId: 'codex', toolName: 'Codex CLI', state: 'ready', createdAt: '', updatedAt: '', expiresAt: '', turnCount: 1 }, message: { role: 'assistant', content: 'done' } });
    await sendAiCliMessage('session-1', 'continue', 600_000, 'workspace-write');
    expect(requestAgentRoute).toHaveBeenCalledWith(expect.objectContaining({ id: 'ai-cli.message', method: 'POST', path: '/api/ai-cli/sessions/session-1/messages', timeoutMs: 0 }), expect.objectContaining({ body: JSON.stringify({ prompt: 'continue', idleTimeoutMs: 600_000, accessMode: 'workspace-write' }) }));
    expect(AGENT_ROUTES.aiCliMessage.timeoutMs).toBe(0);
  });
});

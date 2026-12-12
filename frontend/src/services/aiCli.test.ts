import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_ROUTES } from '../../../contracts/agent-api.js';
import { configureAiCliCredential, createAiCliSession, discoverAiCliModels, getAiCliSession, inspectAiCliAuth, launchAiCliAuth, sendAiCliMessage } from './aiCli';
import { agentRequest, requestAgentRoute } from './agentClient';

vi.mock('./agentClient', () => ({ agentRequest: vi.fn(), requestAgentRoute: vi.fn() }));

describe('AI CLI agent service', () => {
  beforeEach(() => vi.clearAllMocks());

  it('uses the shared long-running route timeout contract for messages', async () => {
    vi.mocked(requestAgentRoute).mockResolvedValue({ schemaVersion: 1, session: { id: 'session-1', toolId: 'codex', toolName: 'Codex CLI', state: 'ready', createdAt: '', updatedAt: '', expiresAt: '', turnCount: 1 }, message: { role: 'assistant', content: 'done' } });
    await sendAiCliMessage('session-1', 'continue', 600_000, 'workspace-write');
    expect(requestAgentRoute).toHaveBeenCalledWith(expect.objectContaining({ id: 'ai-cli.message', method: 'POST', path: '/api/ai-cli/sessions/session-1/messages', timeoutMs: 0 }), expect.objectContaining({ body: JSON.stringify({ prompt: 'continue', idleTimeoutMs: 600_000, accessMode: 'workspace-write' }) }));
    expect(AGENT_ROUTES.aiCliMessage.timeoutMs).toBe(0);
  });

  it('sends an explicit model when creating a CLI session', async () => {
    vi.mocked(agentRequest).mockResolvedValue({ id: 'session-1' });
    await createAiCliSession('codex', '', '', 'binding-1', 'vendor/model-1');
    expect(agentRequest).toHaveBeenCalledWith('/api/ai-cli/sessions', expect.objectContaining({ body: JSON.stringify({ toolId: 'codex', directorySelectionId: '', sourceSessionId: '', projectBindingId: 'binding-1', model: 'vendor/model-1', additionalProjectBindingIds: Array() }) }), 20_000);
  });

  it('sends bounded additional project binding IDs when creating a session', async () => {
    await createAiCliSession('codex', '', '', 'binding-main', '', ['binding-a', 'binding-b']);
    expect(JSON.parse(String(vi.mocked(agentRequest).mock.calls[0][1]?.body))).toMatchObject({ projectBindingId: 'binding-main', additionalProjectBindingIds: ['binding-a', 'binding-b'] });
  });

  it('reads the bounded running activity through the existing session route', async () => {
    vi.mocked(agentRequest).mockResolvedValue({ id: 'session-1', state: 'running', activity: { phase: 'AI 正在分析任务', startedAt: '', lastOutputAt: '', outputBytes: 12 } });
    await getAiCliSession('session-1');
    expect(agentRequest).toHaveBeenCalledWith('/api/ai-cli/sessions/session-1');
  });

  it('sends a CLI API key only to the credential route', async () => {
    await configureAiCliCredential('codex', 'openai', 'secret-key');
    expect(agentRequest).toHaveBeenCalledWith('/api/ai-cli/tools/codex/credential', expect.objectContaining({ method: 'POST', body: JSON.stringify({ providerId: 'openai', apiKey: 'secret-key' }) }));
  });

  it('invokes the official model discovery route only on demand', async () => {
    await discoverAiCliModels('opencode');
    expect(agentRequest).toHaveBeenCalledWith('/api/ai-cli/tools/opencode/models', { method: 'POST' });
    expect(AGENT_ROUTES.aiCliModels.timeoutMs).toBe(10_000);
  });

  it('uses only official OpenCode authentication routes', async () => {
    await inspectAiCliAuth('opencode');
    expect(agentRequest).toHaveBeenLastCalledWith('/api/ai-cli/tools/opencode/auth/status', { method: 'POST' });
    await launchAiCliAuth('opencode');
    expect(agentRequest).toHaveBeenLastCalledWith('/api/ai-cli/tools/opencode/auth/login', { method: 'POST' });
  });
});

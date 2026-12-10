import { describe, expect, it } from 'vitest';
import { buildChatSessionSummary, deleteChatSessionSummary, latestChatSessionSummary, listChatSessionSummaries, saveChatSessionSummary } from './chatSessionSummaries';

const memoryStorage = () => {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
};

describe('chat session summaries', () => {
  it('builds a bounded local recap without retaining raw code or credentials', () => {
    const summary = buildChatSessionSummary({ id: 'session-1', scopeId: 'project:p1', title: '控制器', toolName: 'Codex', startedAt: '2026-12-04T00:00:00.000Z', reason: 'refresh', now: new Date('2026-12-04T01:00:00.000Z'), messages: [
      { role: 'user', content: '分析 UART，apiKey=secret-value-123456' },
      { role: 'assistant', content: '结论如下：```c\nint secret = 1;\n```需要检查超时。' },
    ] });
    expect(summary).toMatchObject({ turnCount: 1, reason: 'refresh', scopeId: 'project:p1' });
    expect(summary?.summary).toContain('需要检查超时');
    expect(summary?.summary).toContain('[代码片段]');
    expect(summary?.summary).not.toContain('secret-value');
    expect(summary?.summary).not.toContain('int secret');
  });

  it('upserts summaries by session, isolates scopes, and supports deletion', () => {
    const storage = memoryStorage();
    const first = buildChatSessionSummary({ id: 'session-1', scopeId: 'assistant', title: 'AI 助手', toolName: 'local', startedAt: '', reason: 'active', messages: [{ role: 'user', content: '问题一' }] })!;
    saveChatSessionSummary(first, storage);
    saveChatSessionSummary({ ...first, summary: '更新后的摘要', updatedAt: '2026-12-04T02:00:00.000Z' }, storage);
    saveChatSessionSummary({ ...first, id: 'session-2', summary: '较早的摘要', updatedAt: '2026-12-04T01:00:00.000Z' }, storage);
    expect(latestChatSessionSummary('assistant', storage)?.summary).toBe('更新后的摘要');
    expect(listChatSessionSummaries('assistant', storage).map(item => item.id)).toEqual(['session-1', 'session-2']);
    expect(latestChatSessionSummary('project:p1', storage)).toBeNull();
    deleteChatSessionSummary('session-1', storage);
    expect(latestChatSessionSummary('assistant', storage)?.id).toBe('session-2');
  });

  it('does not create an empty recap before the user asks a question', () => {
    expect(buildChatSessionSummary({ id: 'empty', scopeId: 'assistant', title: '', toolName: '', startedAt: '', reason: 'disconnect', messages: [{ role: 'assistant', content: '欢迎' }] })).toBeNull();
  });

  it('orders legacy history newest first with deterministic ties', () => {
    const storage = memoryStorage();
    const base = buildChatSessionSummary({ id: 'session-b', scopeId: 'assistant', title: 'AI 助手', toolName: 'local', startedAt: '2026-12-04T00:00:00.000Z', reason: 'active', messages: [{ role: 'user', content: '问题' }] })!;
    storage.setItem('embedkit.chat-session-summaries.v1', JSON.stringify({ schemaVersion: 1, records: [
      { ...base, id: 'session-b', updatedAt: '2026-12-04T01:00:00.000Z' },
      { ...base, id: 'session-newest', updatedAt: '2026-12-04T03:00:00.000Z' },
      { ...base, id: 'session-a', updatedAt: '2026-12-04T01:00:00.000Z' },
    ] }));
    expect(listChatSessionSummaries('assistant', storage).map(item => item.id)).toEqual(['session-newest', 'session-a', 'session-b']);
  });
});

export type ChatSummaryReason = 'active' | 'disconnect' | 'refresh' | 'manual' | 'new-session' | 'model-switch';

export interface ChatSummaryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatSessionSummary {
  schemaVersion: 1;
  id: string;
  scopeId: string;
  title: string;
  toolName: string;
  startedAt: string;
  updatedAt: string;
  turnCount: number;
  reason: ChatSummaryReason;
  summary: string;
}

interface ChatSummaryStore {
  schemaVersion: 1;
  records: ChatSessionSummary[];
}

const STORAGE_KEY = 'embedkit.chat-session-summaries.v1';
const MAX_RECORDS = 24;
const MAX_QUESTION_COUNT = 3;
const MAX_QUESTION_CHARS = 180;
const MAX_CONCLUSION_CHARS = 700;
const MAX_SUMMARY_CHARS = 1_600;

const clip = (value: string, limit: number) => value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
const redact = (value: string) => value
  .replace(/\b(?:sk|key|token)-[a-z0-9_-]{8,}\b/gi, '[已脱敏凭据]')
  .replace(/\bBearer\s+[a-z0-9._~+/-]{8,}/gi, 'Bearer [已脱敏]')
  .replace(/\b(api[_-]?key|token|password)\s*[:=]\s*\S+/gi, '$1=[已脱敏]');
const clean = (value: string, limit: number) => clip(redact(value).replace(/```[\s\S]*?```/g, '[代码片段]').replace(/\s+/g, ' ').trim(), limit);
const compareSummaries = (left: ChatSessionSummary, right: ChatSessionSummary) => {
  const updatedOrder = right.updatedAt.localeCompare(left.updatedAt);
  if (updatedOrder) return updatedOrder;
  const startedOrder = right.startedAt.localeCompare(left.startedAt);
  return startedOrder || left.id.localeCompare(right.id);
};

const readStore = (storage: Pick<Storage, 'getItem'>): ChatSummaryStore => {
  try {
    const parsed = JSON.parse(storage.getItem(STORAGE_KEY) || 'null') as Partial<ChatSummaryStore> | null;
    if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.records)) return { schemaVersion: 1, records: [] };
    return { schemaVersion: 1, records: parsed.records.filter((item): item is ChatSessionSummary => Boolean(item && item.schemaVersion === 1 && typeof item.id === 'string' && typeof item.scopeId === 'string' && typeof item.summary === 'string')).sort(compareSummaries).slice(0, MAX_RECORDS) };
  } catch {
    return { schemaVersion: 1, records: [] };
  }
};

export function buildChatSessionSummary(input: {
  id: string;
  scopeId: string;
  title: string;
  toolName: string;
  startedAt: string;
  messages: ChatSummaryMessage[];
  reason: ChatSummaryReason;
  now?: Date;
}): ChatSessionSummary | null {
  const questions = input.messages.filter(message => message.role === 'user').map(message => clean(message.content, MAX_QUESTION_CHARS)).filter(Boolean);
  if (!questions.length) return null;
  const conclusion = [...input.messages].reverse().find(message => message.role === 'assistant' && message.content.trim());
  const recentQuestions = questions.slice(-MAX_QUESTION_COUNT);
  const questionSummary = recentQuestions.map((question, index) => `${index + 1}. ${question}`).join('；');
  const conclusionSummary = conclusion ? clean(conclusion.content, MAX_CONCLUSION_CHARS) : '本轮在回复完成前中断，暂无完整结论。';
  const updatedAt = (input.now ?? new Date()).toISOString();
  return {
    schemaVersion: 1,
    id: input.id,
    scopeId: input.scopeId,
    title: clean(input.title, 120),
    toolName: clean(input.toolName, 80),
    startedAt: input.startedAt || updatedAt,
    updatedAt,
    turnCount: questions.length,
    reason: input.reason,
    summary: clip(`本轮共 ${questions.length} 个问题。关注内容：${questionSummary}。最近结论：${conclusionSummary}`, MAX_SUMMARY_CHARS),
  };
}

export function saveChatSessionSummary(summary: ChatSessionSummary, storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage) {
  const current = readStore(storage), records = [summary, ...current.records.filter(item => item.id !== summary.id)].sort(compareSummaries).slice(0, MAX_RECORDS);
  try { storage.setItem(STORAGE_KEY, JSON.stringify({ schemaVersion: 1, records } satisfies ChatSummaryStore)); } catch { /* storage full or unavailable: keep chat usable */ }
  return summary;
}

export function listChatSessionSummaries(scopeId: string, storage: Pick<Storage, 'getItem'> = localStorage): ChatSessionSummary[] {
  return readStore(storage).records.filter(item => item.scopeId === scopeId).sort(compareSummaries);
}

export function latestChatSessionSummary(scopeId: string, storage: Pick<Storage, 'getItem'> = localStorage): ChatSessionSummary | null {
  return listChatSessionSummaries(scopeId, storage)[0] ?? null;
}

export function deleteChatSessionSummary(id: string, storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage) {
  const current = readStore(storage);
  try { storage.setItem(STORAGE_KEY, JSON.stringify({ schemaVersion: 1, records: current.records.filter(item => item.id !== id) } satisfies ChatSummaryStore)); } catch { /* keep UI usable */ }
}

export function createChatSessionSummaryId(prefix = 'chat') {
  return `${prefix}-${typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
}

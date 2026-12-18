import { AI_PROVIDERS, type AiConfig } from '../types/ai';
import { agentPaths } from '../application/agent/routes';

const SYSTEM_PROMPT = `你是一个通用嵌入式工程分析助手。你必须依据用户提供的真实工程文件、编译配置、SDK信息和官方资料进行判断，不得把未知平台臆测成STM32或ESP32。
请用中文回答用户的问题。回答时注意：
1. 代码示例使用C语言，配合HAL库或标准库
2. 解释要简洁明了，重点突出
3. 如果涉及硬件操作，说明引脚配置和注意事项
4. 代码中不要添加注释，保持简洁`;

export const LOCAL_PROXY_BASE = (import.meta.env.VITE_LOCAL_PROXY_URL || 'http://127.0.0.1:9999').replace(/\/+$/, '');

export function localProxyUrl(target: string): string {
  return `${LOCAL_PROXY_BASE}${agentPaths.aiProxy(target)}`;
}

const AI_CONFIG_KEY = 'embedkit-ai-config';
const AI_SECRETS_KEY = 'embedkit-ai-secrets';
export const MAX_LOCAL_PROFILES = 16;
type LocalProfile = NonNullable<AiConfig['localProfiles']>[string];
interface StoredAiSecrets { apiKey?: string; customApiKey?: string; localProfileKeys?: Record<string, string> }

function normalizeLocalProfiles(value: unknown): NonNullable<AiConfig['localProfiles']> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const entries: Array<[string, LocalProfile]> = Array();
  for (const [endpoint, profile] of Object.entries(value)) {
    if (!/^https?:\/\//.test(endpoint) || endpoint.length > 2048 || !profile || typeof profile !== 'object') continue;
    const candidate = profile as { model?: unknown; apiKey?: unknown; updatedAt?: unknown };
    if (typeof candidate.model !== 'string' || candidate.model.length > 128 || typeof candidate.apiKey !== 'string' || candidate.apiKey.length > 4096) continue;
    entries.push([endpoint, { model: candidate.model, apiKey: candidate.apiKey, ...(typeof candidate.updatedAt === 'string' && !Number.isNaN(Date.parse(candidate.updatedAt)) ? { updatedAt: candidate.updatedAt } : {}) }]);
  }
  entries.sort((left, right) => (left[1].updatedAt ?? '').localeCompare(right[1].updatedAt ?? ''));
  return Object.fromEntries(entries.slice(-MAX_LOCAL_PROFILES));
}

export function loadStoredAiConfig(): AiConfig | null {
  try {
    const saved = localStorage.getItem(AI_CONFIG_KEY);
    if (!saved) return null;
    const config = JSON.parse(saved) as AiConfig;
    const secrets = JSON.parse(sessionStorage.getItem(AI_SECRETS_KEY) || '{}') as StoredAiSecrets & Partial<AiConfig>;
    const storedProfiles = normalizeLocalProfiles(config.localProfiles);
    const sessionProfileKeys = secrets.localProfileKeys ?? Object.fromEntries(Object.entries(secrets.localProfiles ?? {}).map(([endpoint, profile]) => [endpoint, profile.apiKey]));
    const mergedProfiles = Object.fromEntries(Object.entries(storedProfiles).map(([endpoint, profile]) => [endpoint, { ...profile, apiKey: profile.apiKey || sessionProfileKeys[endpoint] || '' }]));
    const merged: AiConfig = { ...config, schemaVersion: 3, persistSecrets: config.persistSecrets ?? true, apiKey: config.apiKey || secrets.apiKey || '', customApiKey: config.customApiKey || secrets.customApiKey || '', localProfiles: mergedProfiles };
    let migratedProfile = false;
    if (config.provider === 'local' && config.customEndpoint && !merged.localProfiles?.[config.customEndpoint]) {
      merged.localProfiles = { ...merged.localProfiles, [config.customEndpoint]: { model: config.model || '', apiKey: merged.customApiKey || '', updatedAt: new Date().toISOString() } };
      migratedProfile = true;
    }
    if (merged.apiKey !== config.apiKey || merged.customApiKey !== config.customApiKey || config.schemaVersion !== 3 || config.persistSecrets === undefined || migratedProfile) persistAiConfig(merged);
    return merged;
  } catch {
    return null;
  }
}

export function persistAiConfig(config: AiConfig): void {
  const localProfiles = normalizeLocalProfiles(config.localProfiles);
  const persistSecrets = config.persistSecrets ?? true;
  const storedProfiles = persistSecrets ? localProfiles : Object.fromEntries(Object.entries(localProfiles).map(([endpoint, profile]) => [endpoint, { ...profile, apiKey: '' }]));
  localStorage.setItem(AI_CONFIG_KEY, JSON.stringify({ ...config, schemaVersion: 3, persistSecrets, apiKey: persistSecrets ? config.apiKey : '', customApiKey: persistSecrets ? config.customApiKey : '', localProfiles: storedProfiles }));
  if (persistSecrets) sessionStorage.removeItem(AI_SECRETS_KEY);
  else sessionStorage.setItem(AI_SECRETS_KEY, JSON.stringify({ apiKey: config.apiKey, customApiKey: config.customApiKey, localProfileKeys: Object.fromEntries(Object.entries(localProfiles).map(([endpoint, profile]) => [endpoint, profile.apiKey])) } satisfies StoredAiSecrets));
}

export function clearStoredAiConfig(): void {
  localStorage.removeItem(AI_CONFIG_KEY);
  sessionStorage.removeItem(AI_SECRETS_KEY);
}

export function clearStoredAiApiKeys(): void {
  const current = loadStoredAiConfig();
  if (!current) return;
  persistAiConfig({ ...current, apiKey: '', customApiKey: '', localProfiles: Object.fromEntries(Object.entries(current.localProfiles ?? {}).map(([endpoint, profile]) => [endpoint, { ...profile, apiKey: '' }])) });
}

export interface LocalServer {
  name: string;
  kind?: 'ollama' | 'lm-studio' | 'opencode' | 'openai-compatible' | string;
  url: string;
  chatUrl: string;
  version?: string;
  requiresKey?: boolean;
  models: Array<{ id: string; name: string; size?: string; provider?: string }>;
}

export interface AiRequestImage {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  dataUrl: string;
}

export interface AiRequestMessage {
  role: string;
  content: string;
  images?: Array<AiRequestImage>;
}

export interface AiStreamOptions {
  signal?: AbortSignal;
  responseTimeoutMs?: number;
  idleTimeoutMs?: number;
}

const AI_RESPONSE_TIMEOUT_MS = 60_000;
const AI_STREAM_IDLE_TIMEOUT_MS = 90_000;
const LOCAL_DISCOVERY_TIMEOUT_MS = 15_000;

export function toOpenAiMessages(messages: Array<AiRequestMessage>) {
  return messages.map(message => message.images?.length ? {
    role: message.role,
    content: [
      { type: 'text', text: message.content },
      ...message.images.map(image => ({ type: 'image_url', image_url: { url: image.dataUrl } })),
    ],
  } : { role: message.role, content: message.content });
}

export function toGeminiContents(messages: Array<AiRequestMessage>) {
  return messages.map(message => ({
    role: message.role === 'assistant' ? 'model' : 'user',
    parts: [
      { text: message.content },
      ...(message.images || Array<AiRequestImage>()).map(image => ({
        inlineData: { mimeType: image.mimeType, data: image.dataUrl.slice(image.dataUrl.indexOf(',') + 1) },
      })),
    ],
  }));
}

export async function detectLocalServers(): Promise<Array<LocalServer>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOCAL_DISCOVERY_TIMEOUT_MS);
  try {
    const res = await fetch(`${LOCAL_PROXY_BASE}${agentPaths.aiServers}`, { signal: controller.signal });
    if (!res.ok) return [];
    const data = await res.json();
    return data.servers || [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchLocalModels(serverName: string): Promise<Array<{ id: string; name: string; size?: string }>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOCAL_DISCOVERY_TIMEOUT_MS);
  try {
    const res = await fetch(`${LOCAL_PROXY_BASE}${agentPaths.aiModels}?server=${encodeURIComponent(serverName)}`, { signal: controller.signal });
    if (!res.ok) return [];
    const data = await res.json();
    return data.models || [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export async function streamAiResponse(
  config: AiConfig,
  messages: Array<AiRequestMessage>,
  onChunk: (text: string) => void,
  onDone: () => void,
  onError: (error: string) => void,
  options: AiStreamOptions = {},
) {
  const provider = AI_PROVIDERS[config.provider];
  if (!provider) {
    onError('未知的模型提供商');
    return;
  }

  let endpoint: string = provider.endpoint;
  let apiKey: string = provider.apiKey || config.apiKey || '';

  if (config.provider === 'custom') {
    endpoint = config.customEndpoint || '';
    apiKey = config.customApiKey || '';
    if (!endpoint) {
      onError('请先配置自定义 API 地址');
      return;
    }
  }

  if (config.provider === 'local') {
    endpoint = config.customEndpoint || provider.endpoint;
    apiKey = config.customApiKey || '';
  }

  if (provider.requiresKey && !apiKey) {
    onError('请先配置 API Key');
    return;
  }

  const controller = new AbortController();
  const abortFromCaller = () => controller.abort(options.signal?.reason);
  options.signal?.addEventListener('abort', abortFromCaller, { once: true });
  if (options.signal?.aborted) abortFromCaller();
  let timeoutMessage = '';
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const armTimeout = (milliseconds: number, message: string) => {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    timeoutHandle = setTimeout(() => {
      timeoutMessage = message;
      controller.abort();
    }, milliseconds);
  };
  const clearRequestTimeout = () => {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    timeoutHandle = undefined;
  };
  const responseTimeoutMs = options.responseTimeoutMs ?? AI_RESPONSE_TIMEOUT_MS;
  const idleTimeoutMs = options.idleTimeoutMs ?? AI_STREAM_IDLE_TIMEOUT_MS;

  try {
    armTimeout(responseTimeoutMs, `AI 服务在 ${Math.ceil(responseTimeoutMs / 1000)} 秒内未开始响应。连接可能已失效，请检查服务状态后重试。`);
    const requestOptions = {
      signal: controller.signal,
      onResponse: () => armTimeout(idleTimeoutMs, `AI 响应已连续 ${Math.ceil(idleTimeoutMs / 1000)} 秒没有新数据。连接可能已中断，请重试。`),
      onActivity: () => armTimeout(idleTimeoutMs, `AI 响应已连续 ${Math.ceil(idleTimeoutMs / 1000)} 秒没有新数据。连接可能已中断，请重试。`),
    };
    if (config.provider === 'gemini') {
      await streamGemini(config, messages, endpoint, apiKey, onChunk, onDone, onError, requestOptions);
    } else {
      await streamOpenAIFormat(config, messages, endpoint, apiKey, onChunk, onDone, onError, requestOptions);
    }
  } catch (e: any) {
    if (timeoutMessage) {
      onError(timeoutMessage);
      return;
    }
    if (controller.signal.aborted) {
      onError('AI 请求已取消，可以重新发送。');
      return;
    }
    const msg = e.message || e.toString() || '请求失败';
    if ((msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.includes('CORS'))) {
      if (config.provider === 'local') {
        onError(`本地请求被浏览器或代理阻止。\n\n请确认已运行：\ncd EmbedKit/proxy && npm start\n\n默认代理地址：${LOCAL_PROXY_BASE}\n如使用其他地址，请在构建时设置 VITE_LOCAL_PROXY_URL。`);
      } else if (config.provider === 'huggingface') {
        onError('Hugging Face 请求被浏览器 CORS 策略阻止。请切换为 OpenRouter 或其他提供商，或切换到模拟模式。');
      } else {
        onError(`请求被浏览器阻止 (CORS/Network)。请检查服务器是否配置了 CORS 头允许 ${window.location.origin} 访问。`);
      }
    } else {
      onError(msg);
    }
  } finally {
    clearRequestTimeout();
    options.signal?.removeEventListener('abort', abortFromCaller);
  }
}

interface StreamRequestOptions {
  signal: AbortSignal;
  onResponse: () => void;
  onActivity: () => void;
}

async function streamGemini(
  config: AiConfig,
  messages: Array<AiRequestMessage>,
  endpoint: string,
  apiKey: string,
  onChunk: (text: string) => void,
  onDone: () => void,
  onError: (error: string) => void,
  requestOptions: StreamRequestOptions,
) {
  const url = endpoint.replace('{model}', config.model);

  const geminiMessages = toGeminiContents(messages);

  const response = await fetch(`${url}?key=${apiKey}&alt=sse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: geminiMessages,
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 4096,
      },
    }),
    signal: requestOptions.signal,
  });
  requestOptions.onResponse();

  if (!response.ok) {
    const err = await response.text();
    onError(`Gemini API 错误 (${response.status}): ${err}`);
    return;
  }

  await readStream(response, onChunk, onDone, (text) => {
    try {
      const json = JSON.parse(text);
      const content = json.candidates?.[0]?.content?.parts?.[0]?.text;
      return content || '';
    } catch {
      return '';
    }
  }, onError, requestOptions.onActivity);
}

async function streamOpenAIFormat(
  config: AiConfig,
  messages: Array<AiRequestMessage>,
  endpoint: string,
  apiKey: string,
  onChunk: (text: string) => void,
  onDone: () => void,
  onError: (error: string) => void,
  requestOptions: StreamRequestOptions,
) {
  const orMessages = [
    { role: 'system' as const, content: SYSTEM_PROMPT },
    ...toOpenAiMessages(messages),
  ];

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  if (config.provider === 'huggingface' || config.provider === 'local') {
    // Hugging Face doesn't need auth header for unauthenticated access
    // Local provider may not need auth header (Ollama)
    if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`;
    }
  } else {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  if (config.provider === 'openrouter') {
    headers['HTTP-Referer'] = window.location.origin;
    headers['X-Title'] = 'EmbedKit AI';
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: config.model,
      messages: orMessages,
      stream: true,
      max_tokens: 4096,
      temperature: 0.7,
    }),
    signal: requestOptions.signal,
  });
  requestOptions.onResponse();

  if (!response.ok) {
    const err = await response.text();
    const providerName = AI_PROVIDERS[config.provider]?.name || config.provider;
    onError(`${providerName} API 错误 (${response.status}): ${err}`);
    return;
  }

  await readStream(response, onChunk, onDone, (text) => {
    try {
      const json = JSON.parse(text);
      return json.choices?.[0]?.delta?.content || '';
    } catch {
      return '';
    }
  }, onError, requestOptions.onActivity);
}

async function readStream(
  response: Response,
  onChunk: (text: string) => void,
  onDone: () => void,
  extractText: (jsonStr: string) => string,
  onError: (error: string) => void,
  onActivity: () => void,
) {
  const reader = response.body?.getReader();
  if (!reader) {
    onError('不支持流式响应');
    return;
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let receivedText = false;

  const processLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const data = trimmed.slice(5).trim();
    if (!data || data === '[DONE]') return;
    const text = extractText(data);
    if (!text) return;
    receivedText = true;
    onChunk(text);
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      onActivity();

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) processLine(line);
    }
    buffer += decoder.decode();
    if (buffer.trim()) processLine(buffer);
  } finally {
    reader.releaseLock();
  }

  if (receivedText) onDone();
  else onError('AI 服务已结束响应，但没有返回可显示内容。请检查模型兼容性后重试。');
}

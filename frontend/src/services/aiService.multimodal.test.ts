import { afterEach, describe, expect, it, vi } from 'vitest';
import { streamAiResponse, toGeminiContents, toOpenAiMessages, type AiRequestMessage } from './aiService';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const messages: Array<AiRequestMessage> = [
  { role: 'assistant', content: 'ready' },
  { role: 'user', content: '识别电路板', images: [{ mimeType: 'image/png', dataUrl: 'data:image/png;base64,AQID' }] },
];

describe('AI multimodal request conversion', () => {
  it('uses OpenAI-compatible image_url content without changing text-only history', () => {
    expect(toOpenAiMessages(messages)).toEqual([
      { role: 'assistant', content: 'ready' },
      { role: 'user', content: [
        { type: 'text', text: '识别电路板' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } },
      ] },
    ]);
  });

  it('uses Gemini inlineData with raw base64 payload', () => {
    expect(toGeminiContents(messages)).toEqual([
      { role: 'model', parts: [{ text: 'ready' }] },
      { role: 'user', parts: [
        { text: '识别电路板' },
        { inlineData: { mimeType: 'image/png', data: 'AQID' } },
      ] },
    ]);
  });

  it('aborts a request that never starts responding and reports a recoverable timeout', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    })));
    const onError = vi.fn();
    const pending = streamAiResponse(
      { schemaVersion: 2, provider: 'local', model: 'test', apiKey: '', customEndpoint: 'http://localhost/v1/chat/completions' },
      [{ role: 'user', content: 'ping' }],
      vi.fn(),
      vi.fn(),
      onError,
      { responseTimeoutMs: 25, idleTimeoutMs: 50 },
    );

    await vi.advanceTimersByTimeAsync(25);
    await pending;

    expect(onError).toHaveBeenCalledWith(expect.stringContaining('1 秒内未开始响应'));
  });

  it('aborts a response stream that stops producing data', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => Promise.resolve(new Response(new ReadableStream({
      start(streamController) {
        init?.signal?.addEventListener('abort', () => streamController.error(new DOMException('aborted', 'AbortError')), { once: true });
      },
    }), { status: 200 }))));
    const onError = vi.fn();
    const pending = streamAiResponse(
      { schemaVersion: 2, provider: 'local', model: 'test', apiKey: '', customEndpoint: 'http://localhost/v1/chat/completions' },
      [{ role: 'user', content: 'ping' }], vi.fn(), vi.fn(), onError,
      { responseTimeoutMs: 25, idleTimeoutMs: 50 },
    );

    await vi.advanceTimersByTimeAsync(50);
    await pending;

    expect(onError).toHaveBeenCalledWith(expect.stringContaining('没有新数据'));
  });

  it('reports a successful but empty stream instead of leaving a blank assistant reply', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('data: [DONE]', { status: 200 }))));
    const onDone = vi.fn(), onError = vi.fn();

    await streamAiResponse(
      { schemaVersion: 2, provider: 'local', model: 'test', apiKey: '', customEndpoint: 'http://localhost/v1/chat/completions' },
      [{ role: 'user', content: 'ping' }], vi.fn(), onDone, onError,
    );

    expect(onDone).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('没有返回可显示内容'));
  });
});

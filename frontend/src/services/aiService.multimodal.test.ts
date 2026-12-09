import { describe, expect, it } from 'vitest';
import { toGeminiContents, toOpenAiMessages, type AiRequestMessage } from './aiService';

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
});

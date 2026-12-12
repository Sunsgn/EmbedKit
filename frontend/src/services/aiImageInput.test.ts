import { describe, expect, it } from 'vitest';
import { AI_IMAGE_MAX_FILE_BYTES, detectAiImageMime, getAiImageFilesFromClipboard, readAiImageAttachment } from './aiImageInput';

describe('AI image input', () => {
  it('detects supported image signatures instead of trusting the extension', () => {
    expect(detectAiImageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png');
    expect(detectAiImageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(detectAiImageMime(new TextEncoder().encode('RIFF0000WEBP'))).toBe('image/webp');
    expect(detectAiImageMime(new TextEncoder().encode('<svg></svg>'))).toBeNull();
  });

  it('rejects empty, oversized and disguised files', async () => {
    await expect(readAiImageAttachment(new File(Array(), 'empty.png', { type: 'image/png' }))).rejects.toThrow('空文件');
    await expect(readAiImageAttachment(new File([new Uint8Array(AI_IMAGE_MAX_FILE_BYTES + 1)], 'large.png', { type: 'image/png' }))).rejects.toThrow('5 MiB');
    await expect(readAiImageAttachment(new File(['not an image'], 'fake.png', { type: 'image/png' }))).rejects.toThrow('不是有效');
  });
  it('reads screenshots exposed through clipboard items when files is empty', () => {
    const screenshot = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], 'screenshot.png', { type: 'image/png' });
    const data = {
      items: [{ kind: 'file', getAsFile: () => screenshot }],
      files: [],
    } as unknown as DataTransfer;

    expect(getAiImageFilesFromClipboard(data)).toEqual([screenshot]);
  });
});

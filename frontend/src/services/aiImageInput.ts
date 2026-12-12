export const AI_IMAGE_MAX_COUNT = 4;
export const AI_IMAGE_MAX_FILE_BYTES = 5 * 1024 * 1024;
export const AI_IMAGE_MAX_TOTAL_BYTES = 12 * 1024 * 1024;
export const AI_IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp';

export interface AiImageAttachment {
  id: string;
  name: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  size: number;
  dataUrl: string;
}

/** Browsers may expose OS screenshots through clipboard.items instead of files. */
export function getAiImageFilesFromClipboard(data: DataTransfer | null | undefined): Array<File> {
  if (!data) return Array();
  const itemFiles = Array.from(data.items || [])
    .filter(item => item.kind === 'file')
    .map(item => item.getAsFile())
    .filter((file): file is File => Boolean(file));
  return itemFiles.length > 0 ? itemFiles : data?.files ? Array.from(data.files) : Array<File>();
}

export function detectAiImageMime(bytes: Uint8Array): AiImageAttachment['mimeType'] | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF'
    && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

const readAsDataUrl = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('图片读取失败'));
  reader.onerror = () => reject(new Error('图片读取失败'));
  reader.readAsDataURL(file);
});

export async function readAiImageAttachment(file: File): Promise<AiImageAttachment> {
  if (file.size <= 0) throw new Error(`${file.name} 是空文件`);
  if (file.size > AI_IMAGE_MAX_FILE_BYTES) throw new Error(`${file.name} 超过单张 5 MiB 上限`);
  const signature = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const mimeType = detectAiImageMime(signature);
  if (!mimeType) throw new Error(`${file.name} 不是有效的 PNG、JPEG 或 WebP 图片`);
  if (file.type && file.type !== mimeType) throw new Error(`${file.name} 的类型声明与文件内容不一致`);
  const rawDataUrl = await readAsDataUrl(file);
  const dataUrl = rawDataUrl.replace(/^data:[^;,]+/, `data:${mimeType}`);
  return { id: `${Date.now()}-${crypto.randomUUID()}`, name: file.name, mimeType, size: file.size, dataUrl };
}

import { crc16Modbus, formatHex, parseHexBytes } from '../../utils/embeddedTools';

export type FrameChecksum = 'none' | 'sum8' | 'xor8' | 'crc16-modbus';
export type FrameChecksumCoverage = 'frame' | 'body' | 'payload';
export type FrameLengthEndian = 'big' | 'little';
export interface FrameTemplate { header: string; commandBytes: 1 | 2; includeLength: boolean; lengthBytes?: 1 | 2; lengthEndian?: FrameLengthEndian; checksum: FrameChecksum; checksumCoverage?: FrameChecksumCoverage; fixedPayloadLength?: number }
export interface FrameField { name: string; offset: number; length: number; hex: string }
export interface FrameResult { bytes: Uint8Array; hex: string; command: number; payload: Uint8Array; fields: FrameField[] }
export interface StreamFrame { offset: number; end: number; hex: string; result: FrameResult | null; error: string }
export interface FrameStreamResult { frames: StreamFrame[]; noiseBytes: number; trailing: Uint8Array; truncated: boolean }

export function normalizeFrameTemplate(value: unknown): FrameTemplate | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Partial<FrameTemplate>;
  if (typeof item.header !== 'string' || ![1, 2].includes(Number(item.commandBytes)) || typeof item.includeLength !== 'boolean' || !['none', 'sum8', 'xor8', 'crc16-modbus'].includes(String(item.checksum))) return null;
  if (item.checksumCoverage !== undefined && !['frame', 'body', 'payload'].includes(String(item.checksumCoverage))) return null;
  if (item.lengthBytes !== undefined && ![1, 2].includes(Number(item.lengthBytes))) return null;
  if (item.lengthEndian !== undefined && !['big', 'little'].includes(String(item.lengthEndian))) return null;
  try { if (!parseHexBytes(item.header).length) return null; } catch { return null; }
  if (!item.includeLength && (!Number.isInteger(item.fixedPayloadLength) || item.fixedPayloadLength! < 0 || item.fixedPayloadLength! > 65535)) return null;
  const lengthBytes = item.includeLength ? (item.lengthBytes ?? 1) : 0;
  return { header: formatHex(parseHexBytes(item.header)), commandBytes: item.commandBytes as 1 | 2, includeLength: item.includeLength, ...(lengthBytes === 2 ? { lengthBytes: 2 as const, ...(item.lengthEndian === 'little' ? { lengthEndian: 'little' as const } : {}) } : {}), checksum: item.checksum as FrameChecksum, ...(item.checksumCoverage && item.checksumCoverage !== 'frame' ? { checksumCoverage: item.checksumCoverage as FrameChecksumCoverage } : {}), ...(item.includeLength ? {} : { fixedPayloadLength: item.fixedPayloadLength }) };
}

export function frameStreamCsv(result: FrameStreamResult) {
  const cell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
  return ['offset,end,status,command,payload,error,hex', ...result.frames.map(frame => [frame.offset, frame.end, frame.error ? 'error' : 'ok', frame.result?.command, frame.result?.payload.length, frame.error, frame.hex].map(cell).join(','))].join('\r\n');
}

export function frameStreamMarkdown(result: FrameStreamResult, template: FrameTemplate) {
  const escaped = (value: string) => value.replaceAll('|', '\\|').replaceAll('\n', ' ');
  return `# 自定义协议帧分析\n\n- 帧头：${template.header}\n- 命令宽度：${template.commandBytes} 字节\n- 长度字段：${template.includeLength ? `${lengthFieldSize(template)} 字节${lengthFieldSize(template) === 2 ? `（${template.lengthEndian === 'little' ? '小端' : '大端'}）` : ''}，表示命令与负载总字节数` : `无（固定负载 ${template.fixedPayloadLength} 字节）`}\n- 校验：${template.checksum}（覆盖${template.checksumCoverage === 'payload' ? '负载' : template.checksumCoverage === 'body' ? '命令与负载' : '帧头至负载'}）\n- 识别帧：${result.frames.length}\n- 错误帧：${result.frames.filter(frame => frame.error).length}\n- 噪声：${result.noiseBytes} 字节\n- 未完整尾部：${result.trailing.length} 字节\n\n| 偏移 | 状态 | 命令 | 负载字节 | 原始帧/错误 |\n| --- | --- | --- | ---: | --- |\n${result.frames.map(frame => `| ${frame.offset}..${frame.end} | ${frame.error ? '错误' : '正常'} | ${frame.result ? `0x${frame.result.command.toString(16).toUpperCase()}` : '—'} | ${frame.result?.payload.length ?? '—'} | ${escaped(frame.error || frame.hex)} |`).join('\n')}\n`;
}

function checksumSize(kind: FrameChecksum) { return kind === 'none' ? 0 : kind === 'crc16-modbus' ? 2 : 1; }
function lengthFieldSize(template: FrameTemplate) { return template.includeLength ? (template.lengthBytes ?? 1) : 0; }
function encodeLength(value: number, size: number, endian: FrameLengthEndian) {
  const limit = size === 1 ? 0xff : 0xffff;
  if (value > limit) throw new Error(`${size} 字节长度字段不能表示超过 ${limit} 字节的命令与负载`);
  if (size === 1) return [value];
  return endian === 'little' ? [value & 0xff, value >>> 8] : [value >>> 8, value & 0xff];
}
function decodeLength(bytes: Uint8Array, offset: number, size: number, endian: FrameLengthEndian) {
  if (size === 1) return bytes[offset];
  return endian === 'little' ? bytes[offset] + bytes[offset + 1] * 256 : bytes[offset] * 256 + bytes[offset + 1];
}
function checksum(bytes: Uint8Array, kind: FrameChecksum) {
  if (kind === 'none') return new Uint8Array();
  if (kind === 'sum8') return Uint8Array.of(Array.from(bytes).reduce((sum, byte) => sum + byte, 0) & 0xff);
  if (kind === 'xor8') return Uint8Array.of(Array.from(bytes).reduce((sum, byte) => sum ^ byte, 0));
  const crc = crc16Modbus(bytes); return Uint8Array.of(crc & 0xff, crc >>> 8);
}
function checksumSource(template: FrameTemplate, prefix: Uint8Array, headerLength: number, lengthSize: number, payloadOffset: number) {
  if (template.checksumCoverage === 'payload') return prefix.slice(payloadOffset);
  if (template.checksumCoverage === 'body') return prefix.slice(headerLength + lengthSize);
  return prefix;
}
function commandData(command: number, width: 1 | 2) { const limit = width === 1 ? 0xff : 0xffff; if (!Number.isInteger(command) || command < 0 || command > limit) throw new Error(`命令必须是 0 到 ${limit} 的整数`); return width === 1 ? [command] : [command >>> 8, command & 0xff]; }
function field(name: string, offset: number, bytes: Uint8Array): FrameField { return { name, offset, length: bytes.length, hex: formatHex(bytes) }; }

export function buildCustomFrame(template: FrameTemplate, command: number, payloadValue: string): FrameResult {
  const header = parseHexBytes(template.header), payload = parseHexBytes(payloadValue), commandBytes = Uint8Array.from(commandData(command, template.commandBytes));
  if (!header.length) throw new Error('帧头不能为空');
  const bodyLength = commandBytes.length + payload.length, lengthSize = lengthFieldSize(template);
  const length = lengthSize ? encodeLength(bodyLength, lengthSize, template.lengthEndian ?? 'big') : [];
  const prefix = Uint8Array.from([...header, ...length, ...commandBytes, ...payload]);
  const payloadOffset = header.length + lengthSize + template.commandBytes;
  const tail = checksum(checksumSource(template, prefix, header.length, lengthSize, payloadOffset), template.checksum), bytes = Uint8Array.from([...prefix, ...tail]);
  return describe(bytes, template, command, payload);
}

function describe(bytes: Uint8Array, template: FrameTemplate, command: number, payload: Uint8Array): FrameResult {
  const headerLength = parseHexBytes(template.header).length, lengthSize = lengthFieldSize(template);
  const commandOffset = headerLength + lengthSize, payloadOffset = commandOffset + template.commandBytes, checkSize = checksumSize(template.checksum);
  const fields = [field('帧头', 0, bytes.slice(0, headerLength))];
  if (lengthSize) fields.push(field('长度', headerLength, bytes.slice(headerLength, headerLength + lengthSize)));
  fields.push(field('命令', commandOffset, bytes.slice(commandOffset, payloadOffset)), field('负载', payloadOffset, payload));
  if (checkSize) fields.push(field('校验', bytes.length - checkSize, bytes.slice(-checkSize)));
  return { bytes, hex: formatHex(bytes), command, payload, fields };
}

export function parseCustomFrame(template: FrameTemplate, value: string): FrameResult {
  const bytes = parseHexBytes(value), header = parseHexBytes(template.header), checkSize = checksumSize(template.checksum), lengthSize = lengthFieldSize(template);
  const minimum = header.length + lengthSize + template.commandBytes + checkSize;
  if (bytes.length < minimum) throw new Error(`帧长度不足：至少需要 ${minimum} 字节，实际 ${bytes.length} 字节`);
  for (let index = 0; index < header.length; index += 1) if (bytes[index] !== header[index]) throw new Error(`帧头错误：字节偏移 ${index} 期望 0x${header[index].toString(16).padStart(2, '0').toUpperCase()}，实际 0x${bytes[index].toString(16).padStart(2, '0').toUpperCase()}`);
  const lengthOffset = header.length, commandOffset = lengthOffset + lengthSize, payloadOffset = commandOffset + template.commandBytes, payloadEnd = bytes.length - checkSize;
  if (lengthSize) { const declared = decodeLength(bytes, lengthOffset, lengthSize, template.lengthEndian ?? 'big'); if (declared !== payloadEnd - commandOffset) throw new Error(`长度字段错误：字节偏移 ${lengthOffset} 声明 ${declared}，实际 ${payloadEnd - commandOffset}`); }
  if (checkSize) { const actual = bytes.slice(payloadEnd), prefix = bytes.slice(0, payloadEnd), expected = checksum(checksumSource(template, prefix, header.length, lengthSize, payloadOffset), template.checksum); if (formatHex(actual) !== formatHex(expected)) throw new Error(`校验错误：字节偏移 ${payloadEnd} 期望 ${formatHex(expected)}，实际 ${formatHex(actual)}`); }
  let command = 0; for (const byte of bytes.slice(commandOffset, payloadOffset)) command = command * 256 + byte;
  return describe(bytes, template, command, bytes.slice(payloadOffset, payloadEnd));
}

function headerAt(bytes: Uint8Array, header: Uint8Array, offset: number) {
  if (offset + header.length > bytes.length) return false;
  return header.every((byte, index) => bytes[offset + index] === byte);
}

export function parseFrameStream(template: FrameTemplate, value: string, maxFrames = 1000): FrameStreamResult {
  const bytes = parseHexBytes(value), header = parseHexBytes(template.header), checkSize = checksumSize(template.checksum), lengthSize = lengthFieldSize(template);
  if (!header.length) throw new Error('帧头不能为空');
  if (bytes.length > 1024 * 1024) throw new Error('连续数据超过 1 MiB 上限');
  if (!Number.isInteger(maxFrames) || maxFrames < 1 || maxFrames > 10000) throw new Error('最大帧数必须是 1 到 10000');
  if (!template.includeLength && (!Number.isInteger(template.fixedPayloadLength) || template.fixedPayloadLength! < 0 || template.fixedPayloadLength! > 65535)) throw new Error('无长度字段时必须填写固定负载长度');
  const frames: StreamFrame[] = [];
  let cursor = 0, noiseBytes = 0, trailing = new Uint8Array(), truncated = false;
  while (cursor < bytes.length) {
    let start = cursor;
    while (start < bytes.length && !headerAt(bytes, header, start)) start += 1;
    if (start >= bytes.length) { noiseBytes += bytes.length - cursor; break; }
    noiseBytes += start - cursor;
    const lengthOffset = start + header.length;
    if (lengthSize && lengthOffset + lengthSize > bytes.length) { trailing = bytes.slice(start); break; }
    const bodyLength = lengthSize ? decodeLength(bytes, lengthOffset, lengthSize, template.lengthEndian ?? 'big') : template.commandBytes + template.fixedPayloadLength!;
    const totalLength = header.length + lengthSize + bodyLength + checkSize;
    if (bodyLength < template.commandBytes) {
      frames.push({ offset: start, end: Math.min(bytes.length, start + totalLength), hex: formatHex(bytes.slice(start, Math.min(bytes.length, start + totalLength))), result: null, error: `长度字段小于命令宽度：字节偏移 ${lengthOffset}` });
      cursor = start + 1; continue;
    }
    if (start + totalLength > bytes.length) { trailing = bytes.slice(start); break; }
    const candidate = bytes.slice(start, start + totalLength), hex = formatHex(candidate);
    try { frames.push({ offset: start, end: start + totalLength, hex, result: parseCustomFrame(template, hex), error: '' }); cursor = start + totalLength; }
    catch (reason) { frames.push({ offset: start, end: start + totalLength, hex, result: null, error: reason instanceof Error ? reason.message : String(reason) }); cursor = start + 1; }
    if (frames.length >= maxFrames) { truncated = cursor < bytes.length; break; }
  }
  return { frames, noiseBytes, trailing, truncated };
}

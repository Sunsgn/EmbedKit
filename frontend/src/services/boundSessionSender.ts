import { sendNetworkData } from './networkAgent';
import { sendSerialData } from './serialAgent';
import { formatHex, parseHexBytes } from '../utils/embeddedTools';

export const BOUND_SESSION_SEND_MAX_BYTES = 1024 * 1024;
export type BoundSessionTransport = 'serial' | 'tcp' | 'udp';
export interface BoundSessionSendRequest { transport: BoundSessionTransport; sessionId: string; data: string; encoding: 'text' | 'hex'; peer?: string }
export interface BoundSessionSendResult { transport: BoundSessionTransport; sessionId: string; encoding: 'text' | 'hex'; byteLength: number; sent: number; targets?: string[] }
export interface BoundSessionSendDependencies {
  serial: typeof sendSerialData;
  network: typeof sendNetworkData;
}

const defaults: BoundSessionSendDependencies = { serial: sendSerialData, network: sendNetworkData };
const cancelled = () => new DOMException('发送已取消', 'AbortError');
const validSessionId = (value: string) => value.trim().length > 0 && value.length <= 300 && !Array.from(value).some(character => character.charCodeAt(0) < 0x20);

export async function sendBoundSessionData(request: BoundSessionSendRequest, options: { signal?: AbortSignal; dependencies?: Partial<BoundSessionSendDependencies> } = {}): Promise<BoundSessionSendResult> {
  if (options.signal?.aborted) throw cancelled();
  if (!validSessionId(request.sessionId)) throw new Error('会话标识无效');
  if (request.transport !== 'serial' && request.transport !== 'tcp' && request.transport !== 'udp') throw new Error('发送通道不受支持');
  let data = request.data, byteLength: number;
  if (request.encoding === 'hex') { const bytes = parseHexBytes(request.data); data = formatHex(bytes); byteLength = bytes.length; }
  else byteLength = new TextEncoder().encode(request.data).byteLength;
  if (!byteLength) throw new Error('发送内容不能为空');
  if (byteLength > BOUND_SESSION_SEND_MAX_BYTES) throw new Error('单次发送超过 1 MiB 上限');
  const dependencies = { ...defaults, ...options.dependencies };
  const response = request.transport === 'serial'
    ? await dependencies.serial(request.sessionId, data, request.encoding)
    : request.peer === undefined
      ? await dependencies.network(request.sessionId, data, request.encoding)
      : await dependencies.network(request.sessionId, data, request.encoding, request.peer);
  if (options.signal?.aborted) throw cancelled();
  const targets = request.transport === 'serial' ? undefined : (response as { targets?: string[] }).targets;
  return { transport: request.transport, sessionId: request.sessionId, encoding: request.encoding, byteLength, sent: response.sent, ...(targets ? { targets } : {}) };
}

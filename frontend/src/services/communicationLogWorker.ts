import {
  COMMUNICATION_LOG_MAX_CHARS,
  parseCsvLog,
  parsePlainTextLog,
  type CommunicationLogParseResult,
  type CsvLogConfig,
  type PlainTextLogConfig,
} from '../tools/communication-log/communicationLog';

export const MAX_COMMUNICATION_LOG_BYTES = 16 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 20_000;

export type CommunicationLogParseRequest =
  | { mode: 'plain-text'; source: string; config?: PlainTextLogConfig }
  | { mode: 'csv'; source: string; config: CsvLogConfig };

export interface CommunicationLogWorkerResult {
  result: CommunicationLogParseResult;
  execution: 'worker' | 'main-thread-fallback';
}

export interface CommunicationLogWorkerOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

const cancelled = () => new DOMException('通信日志解析已取消', 'AbortError');

function validateSize(source: string) {
  if (source.length > COMMUNICATION_LOG_MAX_CHARS || new TextEncoder().encode(source).byteLength > MAX_COMMUNICATION_LOG_BYTES) {
    throw new Error('通信日志超过 16 MiB 解析上限');
  }
}

function parse(request: CommunicationLogParseRequest, signal?: AbortSignal) {
  return request.mode === 'csv'
    ? parseCsvLog(request.source, request.config, { signal: signal })
    : parsePlainTextLog(request.source, request.config, { signal: signal });
}

const parseWithoutWorker = (
  request: CommunicationLogParseRequest,
  signal?: AbortSignal,
): Promise<CommunicationLogWorkerResult> => Promise.resolve().then(() => {
  if (signal?.aborted) throw cancelled();
  const result = parse(request, signal);
  if (signal?.aborted) throw cancelled();
  return { result, execution: 'main-thread-fallback' };
});

export function parseCommunicationLogInBackground(
  request: CommunicationLogParseRequest,
  options: CommunicationLogWorkerOptions = {},
): Promise<CommunicationLogWorkerResult> {
  try {
    validateSize(request.source);
  } catch (reason) {
    return Promise.reject(reason);
  }
  if (options.signal?.aborted) return Promise.reject(cancelled());
  if (typeof Worker === 'undefined') return parseWithoutWorker(request, options.signal);

  let worker: Worker;
  try {
    worker = new Worker(new URL('../workers/communicationLog.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return parseWithoutWorker(request, options.signal);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timeout);
      options.signal?.removeEventListener('abort', abort);
      worker.terminate();
      callback();
    };
    const abort = () => finish(() => reject(cancelled()));
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const timeout = globalThis.setTimeout(
      () => finish(() => reject(new Error(`通信日志解析超过 ${timeoutMs} ms，已终止后台任务`))),
      timeoutMs,
    );

    options.signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = (event: MessageEvent<
      | { ok: true; result: CommunicationLogParseResult }
      | { ok: false; error: string }
    >) => {
      const message = event.data;
      if (message?.ok === true) finish(() => resolve({ result: message.result, execution: 'worker' }));
      else finish(() => reject(new Error(message?.error || '通信日志后台解析返回无效响应')));
    };
    worker.onerror = () => finish(() => reject(new Error('通信日志后台解析器运行失败')));
    worker.postMessage(request);
  });
}

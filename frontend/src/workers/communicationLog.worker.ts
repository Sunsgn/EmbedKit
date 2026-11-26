/// <reference lib="webworker" />
import {
  parseCsvLog,
  parsePlainTextLog,
  type CsvLogConfig,
  type PlainTextLogConfig,
} from '../tools/communication-log/communicationLog';

type WorkerRequest =
  | { mode: 'plain-text'; source: string; config?: PlainTextLogConfig }
  | { mode: 'csv'; source: string; config: CsvLogConfig };

function validateRequest(value: unknown): WorkerRequest {
  if (!value || typeof value !== 'object') throw new Error('通信日志后台解析请求无效');
  const request = value as Partial<WorkerRequest>;
  if (typeof request.source !== 'string') throw new Error('通信日志后台解析内容无效');
  if (request.mode === 'plain-text') return request as WorkerRequest;
  if (request.mode === 'csv' && request.config && typeof request.config === 'object'
    && Number.isInteger((request.config as CsvLogConfig).dataColumn)
    && (request.config as CsvLogConfig).dataColumn >= 0) return request as WorkerRequest;
  throw new Error('通信日志后台解析模式或 CSV 配置无效');
}

self.onmessage = (event: MessageEvent<unknown>) => {
  try {
    const request = validateRequest(event.data);
    const result = request.mode === 'csv'
      ? parseCsvLog(request.source, request.config)
      : parsePlainTextLog(request.source, request.config);
    self.postMessage({ ok: true, result });
  } catch (reason) {
    self.postMessage({ ok: false, error: reason instanceof Error ? reason.message : String(reason) });
  }
};

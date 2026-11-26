import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_COMMUNICATION_LOG_BYTES,
  parseCommunicationLogInBackground,
} from './communicationLogWorker';

const originalWorker = globalThis.Worker;

afterEach(() => {
  vi.restoreAllMocks();
  if (originalWorker) globalThis.Worker = originalWorker;
  else Reflect.deleteProperty(globalThis, 'Worker');
});

describe('communication log background parsing', () => {
  it('degrades explicitly when Web Worker is unavailable', async () => {
    Reflect.deleteProperty(globalThis, 'Worker');
    const parsed = await parseCommunicationLogInBackground({ mode: 'plain-text', source: '[RX] 01 02' });
    expect(parsed.execution).toBe('main-thread-fallback');
    expect(parsed.result.records[0]).toMatchObject({ direction: 'rx', hex: '01 02' });
  });

  it('returns a worker result and terminates the worker', async () => {
    const terminate = vi.fn();
    class FakeWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      terminate = terminate;
      postMessage() {
        queueMicrotask(() => this.onmessage?.({ data: { ok: true, result: { records: [], summary: { totalLines: 0 } } } } as MessageEvent));
      }
    }
    globalThis.Worker = FakeWorker as unknown as typeof Worker;
    const parsed = await parseCommunicationLogInBackground({ mode: 'csv', source: 'data\n01', config: { dataColumn: 0 } });
    expect(parsed.execution).toBe('worker');
    expect(parsed.result.summary.totalLines).toBe(0);
    expect(terminate).toHaveBeenCalledOnce();
  });

  it('terminates an active worker when cancelled', async () => {
    const terminate = vi.fn();
    class PendingWorker {
      onmessage = null;
      onerror = null;
      terminate = terminate;
      postMessage() {}
    }
    globalThis.Worker = PendingWorker as unknown as typeof Worker;
    const controller = new AbortController();
    const pending = parseCommunicationLogInBackground({ mode: 'plain-text', source: 'RX: 01' }, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(terminate).toHaveBeenCalledOnce();
  });

  it('terminates a worker after its deadline', async () => {
    const terminate = vi.fn();
    class PendingWorker {
      onmessage = null;
      onerror = null;
      terminate = terminate;
      postMessage() {}
    }
    globalThis.Worker = PendingWorker as unknown as typeof Worker;
    await expect(parseCommunicationLogInBackground(
      { mode: 'plain-text', source: 'RX: 01' },
      { timeoutMs: 1 },
    )).rejects.toThrow('已终止后台任务');
    expect(terminate).toHaveBeenCalledOnce();
  });

  it('rejects oversized input before constructing a worker', async () => {
    const worker = vi.fn();
    globalThis.Worker = worker as unknown as typeof Worker;
    await expect(parseCommunicationLogInBackground({
      mode: 'plain-text',
      source: 'x'.repeat(MAX_COMMUNICATION_LOG_BYTES + 1),
    })).rejects.toThrow('16 MiB');
    expect(worker).not.toHaveBeenCalled();
  });
});

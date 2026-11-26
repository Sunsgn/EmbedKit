import { describe, expect, it, vi } from 'vitest';
import { createCommunicationReplayPlan, executeCommunicationReplay } from './communicationReplay';

describe('communication replay', () => {
  it('builds only bounded TX HEX plans', () => {
    const plan = createCommunicationReplayPlan({ sourceId: 'log-1', sourceName: 'device.log', intervalMs: 20, records: [{ sourceLine: 2, direction: 'tx', hex: 'aa bb' }] });
    expect(plan).toMatchObject({ byteLength: 2, repeats: 1, records: [{ sourceLine: 2, hex: 'AA BB' }] });
    expect(() => createCommunicationReplayPlan({ sourceId: 'x', sourceName: 'x', records: [{ sourceLine: 1, direction: 'rx', hex: 'AA' }] })).toThrow('不是 TX');
  });
  it('sends sequentially without retries and returns per-record evidence', async () => {
    const plan = createCommunicationReplayPlan({ sourceId: 'x', sourceName: 'x', intervalMs: 20, records: [{ sourceLine: 2, direction: 'tx', hex: 'AA' }, { sourceLine: 4, direction: 'tx', hex: 'BB CC' }] });
    const send = vi.fn().mockImplementation(async request => ({ transport: request.transport, sessionId: request.sessionId, encoding: 'hex', byteLength: request.data === 'AA' ? 1 : 2, sent: request.data === 'AA' ? 1 : 2 }));
    const result = await executeCommunicationReplay(plan, { transport: 'serial', sessionId: 's1' }, { confirmed: true, send });
    expect(result).toMatchObject({ status: 'completed', sentRecords: 2, sentBytes: 3 }); expect(send).toHaveBeenCalledTimes(2); expect(result.steps.map(step => step.sourceLine)).toEqual([2, 4]);
  });
  it('requires confirmation, stops on failure and supports cancellation', async () => {
    const plan = createCommunicationReplayPlan({ sourceId: 'x', sourceName: 'x', intervalMs: 20, records: [{ sourceLine: 1, direction: 'tx', hex: 'AA' }, { sourceLine: 2, direction: 'tx', hex: 'BB' }] });
    await expect(executeCommunicationReplay(plan, { transport: 'serial', sessionId: 's' }, { confirmed: false })).rejects.toThrow('明确确认');
    const failed = await executeCommunicationReplay(plan, { transport: 'serial', sessionId: 's' }, { confirmed: true, send: vi.fn().mockRejectedValue(new Error('device closed')) }); expect(failed).toMatchObject({ status: 'failed', sentRecords: 0, error: 'device closed' });
    const partial = await executeCommunicationReplay(plan, { transport: 'serial', sessionId: 's' }, { confirmed: true, send: vi.fn().mockResolvedValue({ transport: 'serial', sessionId: 's', encoding: 'hex', byteLength: 1, sent: 0 }) }); expect(partial).toMatchObject({ status: 'failed', sentRecords: 0, error: '来源行 1 仅发送 0/1 B' });
    const controller = new AbortController(); controller.abort(); const stopped = await executeCommunicationReplay(plan, { transport: 'serial', sessionId: 's' }, { confirmed: true, signal: controller.signal, send: vi.fn() }); expect(stopped.status).toBe('stopped');
  });
});

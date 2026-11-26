import { describe, expect, it, vi } from 'vitest';
import { BOUND_SESSION_SEND_MAX_BYTES, sendBoundSessionData } from './boundSessionSender';

describe('bound session sender', () => {
  it('normalizes HEX and delegates only to an existing serial session', async () => {
    const serial = vi.fn().mockResolvedValue({ sent: 2 }), network = vi.fn();
    await expect(sendBoundSessionData({ transport: 'serial', sessionId: 'serial-1', data: 'aa,bb', encoding: 'hex' }, { dependencies: { serial, network } })).resolves.toMatchObject({ byteLength: 2, sent: 2 });
    expect(serial).toHaveBeenCalledWith('serial-1', 'AA BB', 'hex'); expect(network).not.toHaveBeenCalled();
  });
  it('delegates TCP/UDP with an optional peer', async () => {
    const network = vi.fn().mockResolvedValue({ sent: 3, targets: ['peer-1'] });
    const result = await sendBoundSessionData({ transport: 'udp', sessionId: 'network-1', data: 'abc', encoding: 'text', peer: 'peer-1' }, { dependencies: { serial: vi.fn(), network } });
    expect(network).toHaveBeenCalledWith('network-1', 'abc', 'text', 'peer-1'); expect(result.targets).toEqual(['peer-1']);
  });
  it('rejects cancellation, malformed data and resource overflow before sending', async () => {
    const serial = vi.fn(), controller = new AbortController(); controller.abort();
    await expect(sendBoundSessionData({ transport: 'serial', sessionId: 's', data: 'AA', encoding: 'hex' }, { signal: controller.signal, dependencies: { serial } })).rejects.toMatchObject({ name: 'AbortError' });
    await expect(sendBoundSessionData({ transport: 'serial', sessionId: 's', data: 'GG', encoding: 'hex' }, { dependencies: { serial } })).rejects.toThrow();
    await expect(sendBoundSessionData({ transport: 'serial', sessionId: 's', data: 'x'.repeat(BOUND_SESSION_SEND_MAX_BYTES + 1), encoding: 'text' }, { dependencies: { serial } })).rejects.toThrow('1 MiB');
    expect(serial).not.toHaveBeenCalled();
  });
});

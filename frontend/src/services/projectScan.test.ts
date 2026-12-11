import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProjectBinding, PROJECT_SCAN_REQUEST_TIMEOUT_MS, scanBoundProject, scanSelectedProject } from './projectScan';

afterEach(() => vi.unstubAllGlobals());

describe('project scan service', () => {
  it('requests the fixed extended profile without caller-controlled traversal limits', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ schemaVersion: 1, rootName: 'firmware', recognition: {}, inventory: {}, artifacts: [] }), { headers: { 'Content-Type': 'application/json', 'X-EmbedKit-Protocol': '1' } }));
    vi.stubGlobal('fetch', fetch);
    await scanSelectedProject('12345678-1234-1234-1234-123456789abc', 'extended');
    const init = fetch.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ selectionId: '12345678-1234-1234-1234-123456789abc', scanMode: 'extended' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(PROJECT_SCAN_REQUEST_TIMEOUT_MS.extended).toBe(135_000);
  });

  it('creates and reuses an opaque Agent binding without sending an absolute path', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ schemaVersion: 1, bindingId: '12345678-1234-1234-1234-123456789abc', displayName: 'firmware', verifiedAt: '2026-10-15T00:00:00.000Z' }), { status: 201, headers: { 'Content-Type': 'application/json', 'X-EmbedKit-Protocol': '1' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ schemaVersion: 1, rootName: 'firmware', recognition: {}, inventory: {}, artifacts: [] }), { headers: { 'Content-Type': 'application/json', 'X-EmbedKit-Protocol': '1' } }));
    vi.stubGlobal('fetch', fetch);
    await createProjectBinding('selection-token');
    await scanBoundProject('12345678-1234-1234-1234-123456789abc');
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({ selectionId: 'selection-token' });
    expect(JSON.parse(String(fetch.mock.calls[1][1].body))).toEqual({ bindingId: '12345678-1234-1234-1234-123456789abc', scanMode: 'standard' });
    expect(String(fetch.mock.calls[1][1].body)).not.toMatch(/[A-Z]:\\/);
  });
});

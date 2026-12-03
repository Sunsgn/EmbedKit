import { afterEach, describe, expect, it, vi } from 'vitest';
import { scanSelectedProject } from './projectScan';

afterEach(() => vi.unstubAllGlobals());

describe('project scan service', () => {
  it('requests the fixed extended profile without caller-controlled traversal limits', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ schemaVersion: 1, rootName: 'firmware', recognition: {}, inventory: {}, artifacts: [] }), { headers: { 'Content-Type': 'application/json', 'X-EmbedKit-Protocol': '1' } }));
    vi.stubGlobal('fetch', fetch);
    await scanSelectedProject('12345678-1234-1234-1234-123456789abc', 'extended');
    const init = fetch.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ selectionId: '12345678-1234-1234-1234-123456789abc', scanMode: 'extended' });
  });
});

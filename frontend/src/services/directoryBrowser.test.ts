import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeDirectoryBrowser, createDirectoryNode, listDirectoryNode, selectDirectoryNode, startDirectoryBrowser } from './directoryBrowser'

describe('directory browser client', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('uses opaque node and session routes without submitting a local path', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ schemaVersion: 1, sessionId: 'a', roots: [] }), { status: 201, headers: { 'Content-Type': 'application/json', 'X-EmbedKit-Protocol': '1' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ schemaVersion: 1, current: {}, directories: [] }), { status: 200, headers: { 'Content-Type': 'application/json', 'X-EmbedKit-Protocol': '1' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ nodeId: 'child' }), { status: 201, headers: { 'Content-Type': 'application/json', 'X-EmbedKit-Protocol': '1' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ selectionId: 's' }), { status: 200, headers: { 'Content-Type': 'application/json', 'X-EmbedKit-Protocol': '1' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ closed: true }), { status: 200, headers: { 'Content-Type': 'application/json', 'X-EmbedKit-Protocol': '1' } }))
    vi.stubGlobal('fetch', fetchMock)
    await startDirectoryBrowser(); await listDirectoryNode('11111111-1111-4111-8111-111111111111'); await createDirectoryNode('11111111-1111-4111-8111-111111111111', 'firmware-workspace'); await selectDirectoryNode('11111111-1111-4111-8111-111111111111'); await closeDirectoryBrowser('22222222-2222-4222-8222-222222222222')
    expect(fetchMock.mock.calls.map(call => String(call[0]))).toEqual([
      'http://127.0.0.1:9999/api/files/directory-browser/sessions',
      'http://127.0.0.1:9999/api/files/directory-browser/nodes/11111111-1111-4111-8111-111111111111',
      'http://127.0.0.1:9999/api/files/directory-browser/nodes/11111111-1111-4111-8111-111111111111/directories',
      'http://127.0.0.1:9999/api/files/directory-browser/nodes/11111111-1111-4111-8111-111111111111/select',
      'http://127.0.0.1:9999/api/files/directory-browser/sessions/22222222-2222-4222-8222-222222222222',
    ])
    expect(fetchMock.mock.calls[2][1]?.body).toBe(JSON.stringify({ name: 'firmware-workspace' }))
    expect(fetchMock.mock.calls.every(call => !String(call[1]?.body ?? '').includes(':\\'))).toBe(true)
  })
})

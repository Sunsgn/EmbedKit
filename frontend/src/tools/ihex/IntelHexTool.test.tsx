import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import IntelHexTool from './IntelHexTool';
import { readLocalFileBytes, revokeLocalPath } from '../../services/localFiles';

vi.mock('../../services/localFiles', () => ({ readLocalFileBytes: vi.fn(), revokeLocalPath: vi.fn() }));
const hex = ':020000040800F2\n:020010000102EB\n:020014000304E3\n:00000001FF';

describe('IntelHexTool authorized build artifact workflow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(readLocalFileBytes).mockResolvedValue({ metadata: { id: 'selection-hex', kind: 'file', name: 'app.hex', size: hex.length, modifiedAt: '', expiresAt: '' }, bytes: new TextEncoder().encode(hex) });
    vi.mocked(revokeLocalPath).mockResolvedValue({ revoked: true });
  });

  it('loads, validates, revokes and exposes layout/export evidence', async () => {
    render(<MemoryRouter initialEntries={[{ pathname: '/toolbox/ihex', state: { selectionId: 'selection-hex', fileName: 'release.hex', source: 'build-artifact', buildId: 'build-hex', artifactIndex: 0, artifactType: 'hex', size: hex.length, modifiedAt: '2026-10-12T00:00:00.000Z' } }]}><IntelHexTool /></MemoryRouter>);
    await waitFor(() => expect(readLocalFileBytes).toHaveBeenCalledWith('selection-hex', 16 * 1024 * 1024, expect.any(Function)));
    await waitFor(() => expect(revokeLocalPath).toHaveBeenCalledWith('selection-hex'));
    expect(screen.getByText('release.hex')).toBeVisible();
    expect(screen.getByText('4 / 2')).toBeVisible();
    expect(screen.getByText('2 / 1')).toBeVisible();
    expect(screen.getByText('地址空洞')).toBeVisible();
    expect(screen.getByRole('button', { name: '导出 BIN' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '导出布局 JSON' })).toBeEnabled();
    expect(screen.getByText('当前产物已记录')).toBeVisible();
  });
});

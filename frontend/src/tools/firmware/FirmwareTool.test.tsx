import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import FirmwareTool from './FirmwareTool';
import { readLocalFileBytes, revokeLocalPath } from '../../services/localFiles';
import { createFirmwareIdentityRecords } from '../../services/firmwareIdentity';
import { saveFirmwareArtifactIdentity } from '../../services/productStorage';

vi.mock('../../services/localFiles', () => ({ readLocalFileBytes: vi.fn(), revokeLocalPath: vi.fn() }));
vi.mock('../../services/firmwareIdentity', () => ({ createFirmwareIdentityRecords: vi.fn() }));
vi.mock('../../services/productStorage', () => ({ saveFirmwareArtifactIdentity: vi.fn() }));

describe('FirmwareTool authorized build artifact workflow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(readLocalFileBytes).mockResolvedValue({ metadata: { id: 'selection-bin', kind: 'file', name: 'app.bin', size: 4, modifiedAt: '', expiresAt: '' }, bytes: new Uint8Array([1, 2, 3, 4]) });
    vi.mocked(revokeLocalPath).mockResolvedValue({ revoked: true });
    vi.mocked(createFirmwareIdentityRecords).mockResolvedValue({
      artifact: { schemaVersion: 1, id: 'artifact-1', buildId: 'build-bin', kind: 'bin', fileName: 'release.bin', byteLength: 4, sha256: 'a'.repeat(64), capturedAt: '2026-10-14T00:00:00.000Z' },
      firmware: { schemaVersion: 1, id: 'firmware-1', buildArtifactId: 'artifact-1', sha256: 'a'.repeat(64), byteLength: 4, format: 'bin', capturedAt: '2026-10-14T00:00:00.000Z' },
    });
    vi.mocked(saveFirmwareArtifactIdentity).mockResolvedValue();
  });

  it('loads a build BIN into the first segment, requires base-address confirmation, and revokes access', async () => {
    render(<MemoryRouter initialEntries={[{ pathname: '/toolbox/firmware', state: { selectionId: 'selection-bin', fileName: 'release.bin', source: 'build-artifact', buildId: 'build-bin', artifactIndex: 0, artifactType: 'bin', size: 4, modifiedAt: '2026-10-12T00:00:00.000Z' } }]}><FirmwareTool /></MemoryRouter>);
    await waitFor(() => expect(readLocalFileBytes).toHaveBeenCalledWith('selection-bin', 64 * 1024 * 1024, expect.any(Function)));
    await waitFor(() => expect(revokeLocalPath).toHaveBeenCalledWith('selection-bin'));
    await waitFor(() => expect(saveFirmwareArtifactIdentity).toHaveBeenCalled());
    expect(screen.getByText(/release\.bin（4 B）/)).toBeVisible();
    expect(screen.getByText(/BIN 不包含加载地址，请确认/)).toBeVisible();
    expect(screen.getByText('当前产物已记录')).toBeVisible();
    expect(screen.getByText('4 B / 0 B')).toBeVisible();
    expect(screen.getByRole('button', { name: '导出发布清单' })).toBeEnabled();
    expect(screen.getByText(/固件身份已保存.*SHA-256/)).toBeVisible();
  });

  it('keeps analysis available but marks the build record failed when fingerprint verification fails', async () => {
    vi.mocked(createFirmwareIdentityRecords).mockRejectedValue(new Error('构建记录 SHA-256 与实际读取文件不一致'));
    render(<MemoryRouter initialEntries={[{ pathname: '/toolbox/firmware', state: { selectionId: 'selection-bin', fileName: 'release.bin', source: 'build-artifact', buildId: 'build-bin', artifactIndex: 0, artifactType: 'bin', size: 4, modifiedAt: '2026-10-12T00:00:00.000Z', sha256: 'f'.repeat(64) } }]}><FirmwareTool /></MemoryRouter>);

    expect(await screen.findByRole('alert')).toHaveTextContent(/固件身份未保存.*SHA-256.*不一致/);
    expect(screen.getByText(/release\.bin（4 B）/)).toBeVisible();
    expect(screen.getByText('当前产物分析失败')).toBeVisible();
    expect(saveFirmwareArtifactIdentity).not.toHaveBeenCalled();
    await waitFor(() => expect(revokeLocalPath).toHaveBeenCalledWith('selection-bin'));
  });

  it('compares all segments assigned to baseline and current release groups', async () => {
    const { container } = render(<MemoryRouter><FirmwareTool /></MemoryRouter>);
    const inputs = container.querySelectorAll<HTMLInputElement>('input[type="file"]');
    fireEvent.change(inputs[1], { target: { files: [new File([Uint8Array.of(1, 2)], 'old.bin')] } });
    fireEvent.change(inputs[2], { target: { files: [new File([Uint8Array.of(1, 9)], 'new.bin')] } });
    await screen.findByText(/old\.bin（2 B/); await screen.findByText(/new\.bin（2 B/);
    fireEvent.change(screen.getByDisplayValue('08010000'), { target: { value: '08000000' } });
    fireEvent.change(screen.getByLabelText('old.bin 比较分组'), { target: { value: 'baseline' } });
    fireEvent.change(screen.getByLabelText('new.bin 比较分组'), { target: { value: 'current' } });
    expect(screen.getByRole('button', { name: '导出整组差异 CSV' })).toBeEnabled();
    expect(screen.getByText('CHANGED · 0x8000001–0x8000001 · 1 B')).toBeVisible();
  });
});

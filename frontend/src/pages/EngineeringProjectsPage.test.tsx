import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import EngineeringProjectsPage from './EngineeringProjectsPage';
import { listEngineeringProjects, saveEngineeringProject } from '../services/productStorage';
import { getAgentStatus } from '../services/agentClient';
import { selectLocalDirectory, revokeLocalPath } from '../services/localFiles';
import { revokeProjectBinding, scanBoundProject, scanSelectedProject } from '../services/projectScan';

vi.mock('../services/productStorage', () => ({ deleteEngineeringProject: vi.fn(), listEngineeringProjects: vi.fn(), saveEngineeringProject: vi.fn() }));
vi.mock('../services/agentClient', async importOriginal => ({ ...(await importOriginal<typeof import('../services/agentClient')>()), getAgentStatus: vi.fn() }));
vi.mock('../services/localFiles', () => ({ selectLocalDirectory: vi.fn(), revokeLocalPath: vi.fn() }));
vi.mock('../services/projectScan', () => ({ createProjectBinding: vi.fn(), revokeProjectBinding: vi.fn(), scanBoundProject: vi.fn(), scanSelectedProject: vi.fn() }));

const renderPage = () => render(<MemoryRouter><EngineeringProjectsPage /></MemoryRouter>);
const LocationProbe = () => <span data-testid="location">{useLocation().pathname}{useLocation().search}</span>;
const project = { schemaVersion: 4 as const, id: 'project-1', name: '控制器工程', productModel: 'EK-1', chipModel: 'Generic MCU', description: '', tags: [], features: [], environmentRequirements: [], resourceLinks: [], source: { kind: 'manual' as const, displayName: '' }, createdAt: '', updatedAt: '2026-10-15T00:00:00.000Z' };

describe('EngineeringProjectsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.mocked(listEngineeringProjects).mockResolvedValue([project]);
    vi.mocked(saveEngineeringProject).mockResolvedValue();
    vi.mocked(getAgentStatus).mockResolvedValue({ available: true, name: 'Agent', version: '1', protocolVersion: 1, uptimeSeconds: 1, capabilities: ['project-scan'], serialSessions: 0, networkSessions: 0, buildJobs: 0 });
    vi.mocked(revokeLocalPath).mockResolvedValue({ revoked: true });
    vi.mocked(revokeProjectBinding).mockResolvedValue({ revoked: true });
  });

  it('shows project recognition as the primary workspace and keeps descriptive fields in details', async () => {
    renderPage();
    expect((await screen.findAllByText('控制器工程')).length).toBe(2);
    expect(screen.getByText('工程识别结果')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '说明与备注' }));
    expect(screen.getByDisplayValue('控制器工程')).toBeVisible();
    expect(screen.getByText('程序功能')).toBeVisible();
    expect(screen.getByText('可选环境备注')).toBeVisible();
    expect(screen.queryByText('测试设备')).not.toBeInTheDocument();
    expect(screen.queryByText('通道配置')).not.toBeInTheDocument();
  });

  it('opens project analysis with a refresh-safe project id in the URL', async () => {
    render(<MemoryRouter initialEntries={['/engineering']}><Routes><Route path="*" element={<><EngineeringProjectsPage /><LocationProbe /></>} /></Routes></MemoryRouter>);
    await screen.findAllByText('控制器工程');

    fireEvent.click(screen.getByRole('button', { name: /工程分析/ }));

    expect(screen.getByTestId('location')).toHaveTextContent('/projects?projectId=project-1');
  });

  it('does not create a fake default project when storage is empty', async () => {
    vi.mocked(listEngineeringProjects).mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText('从真实工程目录开始')).toBeVisible();
    expect(saveEngineeringProject).not.toHaveBeenCalled();
  });

  it('rescans an already authorized project without opening the directory picker again', async () => {
    localStorage.setItem('embedkit.project-local-bindings', JSON.stringify([{ projectId: project.id, path: 'D:\\firmware', bindingId: '12345678-1234-1234-1234-123456789abc', verifiedAt: '2026-10-15T00:00:00.000Z' }]));
    vi.mocked(getAgentStatus).mockResolvedValue({ available: true, name: 'Agent', version: '1', protocolVersion: 1, uptimeSeconds: 1, capabilities: ['project-scan', 'project-binding'], serialSessions: 0, networkSessions: 0, buildJobs: 0 });
    vi.mocked(scanBoundProject).mockResolvedValue({ schemaVersion: 1, rootName: 'firmware', durationMs: 12, recognition: { projectTypes: ['通用嵌入式源码工程'], frameworks: [], ides: [], toolchains: [], buildSystems: [], chipCandidates: [], confidence: 0, evidence: [], unknowns: [] }, inventory: { scannedAt: '2026-10-15T01:00:00.000Z', fileCount: 1, directoryCount: 1, sourceFileCount: 1, configFileCount: 0, artifactCount: 0, maxFiles: 5000, maxDepth: 12, truncated: false, entries: [], warnings: [] }, artifacts: [] });
    renderPage();
    const button = await screen.findByRole('button', { name: '重新扫描' });
    fireEvent.click(button);
    await waitFor(() => expect(scanBoundProject).toHaveBeenCalledWith('12345678-1234-1234-1234-123456789abc', 'standard'));
    expect(selectLocalDirectory).not.toHaveBeenCalled();
  });

  it('selects, scans and saves a real local project without persisting an absolute path', async () => {
    vi.mocked(listEngineeringProjects).mockResolvedValue([]);
    vi.mocked(selectLocalDirectory).mockResolvedValue({ cancelled: false, kind: 'directory', path: 'D:\\firmware', name: 'firmware', selectionId: 'selection-1' });
    vi.mocked(scanSelectedProject).mockResolvedValue({ schemaVersion: 1, rootName: 'firmware', durationMs: 12, recognition: { projectTypes: ['通用嵌入式源码工程'], frameworks: [], ides: [], toolchains: [], buildSystems: ['CMake'], chipCandidates: [], confidence: 1, evidence: [{ category: 'buildSystems', value: 'CMake', path: 'CMakeLists.txt', confidence: 'high', detail: '发现 CMakeLists.txt' }], unknowns: ['框架/RTOS未识别'] }, inventory: { scannedAt: '2026-10-15T01:00:00.000Z', fileCount: 2, directoryCount: 1, sourceFileCount: 1, configFileCount: 1, artifactCount: 0, maxFiles: 5000, maxDepth: 12, truncated: false, entries: [], warnings: [] }, artifacts: [] });
    renderPage();
    await screen.findByText('从真实工程目录开始');
    const button = screen.getAllByRole('button', { name: '选择本地工程目录' }).find(item => item.textContent?.includes('选择本地工程目录'))!;
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(saveEngineeringProject).toHaveBeenCalled());
    const saved = vi.mocked(saveEngineeringProject).mock.calls[0][0];
    expect(saved).toMatchObject({ name: 'firmware', schemaVersion: 4, source: { kind: 'local-directory', displayName: 'firmware' }, recognition: { buildSystems: ['CMake'] } });
    expect(JSON.stringify(saved)).not.toContain('D:\\firmware');
    expect(scanSelectedProject).toHaveBeenCalledWith('selection-1', 'standard');
    expect(revokeLocalPath).toHaveBeenCalledWith('selection-1');
  });

  it('offers a bounded extended rescan when the standard scan is incomplete', async () => {
    const truncatedProject = { ...project, inventory: { scannedAt: '2026-10-15T01:00:00.000Z', scanMode: 'standard' as const, fileCount: 5000, directoryCount: 120, sourceFileCount: 3000, configFileCount: 20, artifactCount: 2, maxFiles: 5000, maxDepth: 12, truncated: true, limitReasons: ['file-count' as const], unscannedDirectoryCount: 8, entries: [], warnings: ['已达到文件数量上限 5000，仍有目录未完成扫描'] }, artifacts: [] };
    vi.mocked(listEngineeringProjects).mockResolvedValue([truncatedProject]);
    vi.mocked(getAgentStatus).mockResolvedValue({ available: true, name: 'Agent', version: '1', protocolVersion: 1, uptimeSeconds: 1, capabilities: ['project-scan', 'project-scan-extended'], serialSessions: 0, networkSessions: 0, buildJobs: 0 });
    vi.mocked(selectLocalDirectory).mockResolvedValue({ cancelled: false, kind: 'directory', path: 'D:\\firmware', name: 'firmware', selectionId: 'selection-extended' });
    vi.mocked(scanSelectedProject).mockResolvedValue({ schemaVersion: 1, rootName: 'firmware', durationMs: 100, recognition: { projectTypes: ['通用嵌入式源码工程'], frameworks: [], ides: [], toolchains: [], buildSystems: [], chipCandidates: [], confidence: 0, evidence: [], unknowns: [] }, inventory: { ...truncatedProject.inventory, scanMode: 'extended', fileCount: 8000, maxFiles: 50000, maxDepth: 32, truncated: false, limitReasons: [], unscannedDirectoryCount: 0, warnings: [] }, artifacts: [] });
    renderPage();
    const button = await screen.findByRole('button', { name: '扩大范围重扫' });
    expect(screen.getByText(/至少 8 个目录未完成扫描/)).toBeVisible();
    fireEvent.click(button);
    await waitFor(() => expect(scanSelectedProject).toHaveBeenCalledWith('selection-extended', 'extended'));
    await waitFor(() => expect(saveEngineeringProject).toHaveBeenCalled());
  });

  it('keeps incomplete evidence visible when the Agent lacks extended scan capability', async () => {
    vi.mocked(listEngineeringProjects).mockResolvedValue([{ ...project, inventory: { scannedAt: '2026-10-15T01:00:00.000Z', fileCount: 5000, directoryCount: 10, sourceFileCount: 100, configFileCount: 2, artifactCount: 0, maxFiles: 5000, maxDepth: 12, truncated: true, entries: [], warnings: ['已达到文件数量上限 5000'] }, artifacts: [] }]);
    renderPage();
    expect(await screen.findByText(/更新 Local Agent 后可使用扩大范围重扫/)).toBeVisible();
    expect(screen.queryByRole('button', { name: '扩大范围重扫' })).not.toBeInTheDocument();
  });
});

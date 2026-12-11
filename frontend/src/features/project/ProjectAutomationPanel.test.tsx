import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineeringProject } from '../../types/product';
import { listProjectInspectionRuns, listProjectInspectionTasks, runProjectInspectionTask, updateProjectInspectionTask } from '../../services/projectInspections';
import ProjectAutomationPanel from './ProjectAutomationPanel';

vi.mock('../../services/projectInspections', async importOriginal => ({
  ...(await importOriginal<typeof import('../../services/projectInspections')>()),
  createProjectInspectionTask: vi.fn(),
  deleteProjectInspectionTask: vi.fn(),
  listProjectInspectionRuns: vi.fn(),
  listProjectInspectionTasks: vi.fn(),
  runProjectInspectionTask: vi.fn(),
  updateProjectInspectionTask: vi.fn(),
}));

const project = { id: 'project-1', name: '控制器工程' } as EngineeringProject;
const task = (id: string, name: string, workflowOrder: number) => ({
  schemaVersion: 1 as const,
  id,
  projectId: project.id,
  bindingId: 'binding-1',
  name,
  enabled: true,
  scanMode: 'standard' as const,
  schedule: { kind: 'manual' as const },
  workflowOrder,
  createdAt: '2026-12-11T00:00:00.000Z',
  updatedAt: '2026-12-11T00:00:00.000Z',
});

describe('ProjectAutomationPanel workflow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listProjectInspectionTasks).mockResolvedValue([
      task('first', '结构检查', 0),
      task('second', '产物检查', 1),
      task('third', '报告检查', 2),
    ]);
    vi.mocked(listProjectInspectionRuns).mockResolvedValue([]);
  });

  it('runs enabled tasks in display order and stops after the first failure', async () => {
    vi.mocked(runProjectInspectionTask)
      .mockResolvedValueOnce({ schemaVersion: 1, id: 'run-1', taskId: 'first', projectId: project.id, taskName: '结构检查', trigger: 'manual', state: 'unchanged', startedAt: '' })
      .mockResolvedValueOnce({ schemaVersion: 1, id: 'run-2', taskId: 'second', projectId: project.id, taskName: '产物检查', trigger: 'manual', state: 'failed', startedAt: '', error: { code: 'SCAN_FAILED', message: '扫描失败' } });

    render(<ProjectAutomationPanel project={project} binding={{ projectId: project.id, path: 'D:\\firmware', bindingId: 'binding-1', verifiedAt: '' }} supported />);
    fireEvent.click(await screen.findByRole('button', { name: '运行流程' }));

    await waitFor(() => expect(runProjectInspectionTask).toHaveBeenCalledTimes(2));
    expect(vi.mocked(runProjectInspectionTask).mock.calls.map(([id]) => id)).toEqual(['first', 'second']);
    expect(await screen.findByRole('alert')).toHaveTextContent('流程已在“产物检查”停止：扫描失败');
  });

  it('persists a changed workflow position through the task update API', async () => {
    vi.mocked(updateProjectInspectionTask).mockResolvedValue(task('first', '结构检查', 1));
    render(<ProjectAutomationPanel project={project} binding={{ projectId: project.id, path: 'D:\\firmware', bindingId: 'binding-1', verifiedAt: '' }} supported />);

    fireEvent.click(await screen.findByRole('button', { name: '下移 结构检查' }));

    await waitFor(() => expect(updateProjectInspectionTask).toHaveBeenCalledWith('first', { workflowPosition: 1 }));
    expect(screen.getByRole('button', { name: '上移 结构检查' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '下移 报告检查' })).toBeDisabled();
  });
});

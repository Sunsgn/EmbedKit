import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineeringProject } from '../../types/product';
import { controlProjectInspectionWorkflow, createProjectInspectionTask, getProjectInspectionWorkflowStatus, listProjectInspectionRuns, listProjectInspectionTasks, runProjectInspectionWorkflow, updateProjectInspectionTask } from '../../services/projectInspections';
import ProjectAutomationPanel from './ProjectAutomationPanel';

vi.mock('../../services/projectInspections', async importOriginal => ({
  ...(await importOriginal<typeof import('../../services/projectInspections')>()),
  createProjectInspectionTask: vi.fn(),
  controlProjectInspectionWorkflow: vi.fn(),
  getProjectInspectionWorkflowStatus: vi.fn(),
  deleteProjectInspectionTask: vi.fn(),
  listProjectInspectionRuns: vi.fn(),
  listProjectInspectionTasks: vi.fn(),
  runProjectInspectionTask: vi.fn(),
  runProjectInspectionWorkflow: vi.fn(),
  updateProjectInspectionTask: vi.fn(),
}));
vi.mock('../../services/aiCli', () => ({ AI_CLI_PROMPT_MAX_CHARS: 64_000, listAiCliTools: vi.fn(() => Promise.resolve({ schemaVersion: 1, tools: [{ id: 'codex', name: 'Codex CLI', available: true, version: '1.0' }] })) }));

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

  it('delegates the complete ordered workflow to the Local Agent', async () => {
    vi.mocked(runProjectInspectionWorkflow).mockResolvedValue({ schemaVersion: 1, projectId: project.id, state: 'failed', runs: [
      { schemaVersion: 1, id: 'run-1', taskId: 'first', projectId: project.id, taskName: '结构检查', trigger: 'manual', state: 'passed', startedAt: '' },
      { schemaVersion: 1, id: 'run-2', taskId: 'second', projectId: project.id, taskName: '产物检查', trigger: 'manual', state: 'failed', startedAt: '', error: { code: 'AI_CLI_EXITED', message: 'AI 执行失败' } },
    ] });

    render(<ProjectAutomationPanel project={project} binding={{ projectId: project.id, path: 'D:\\firmware', bindingId: 'binding-1', verifiedAt: '' }} supported />);
    fireEvent.click(await screen.findByRole('button', { name: '启动 AI 流程' }));

    await waitFor(() => expect(runProjectInspectionWorkflow).toHaveBeenCalledWith(project.id));
    expect(await screen.findByRole('alert')).toHaveTextContent('AI 流程已在“产物检查”停止：AI 执行失败');
  });

  it('persists a changed workflow position through the task update API', async () => {
    vi.mocked(updateProjectInspectionTask).mockResolvedValue(task('first', '结构检查', 1));
    render(<ProjectAutomationPanel project={project} binding={{ projectId: project.id, path: 'D:\\firmware', bindingId: 'binding-1', verifiedAt: '' }} supported />);

    fireEvent.click(await screen.findByRole('button', { name: '下移 结构检查' }));

    await waitFor(() => expect(updateProjectInspectionTask).toHaveBeenCalledWith('first', { workflowPosition: 1 }));
    expect(screen.getByRole('button', { name: '上移 结构检查' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '下移 报告检查' })).toBeDisabled();
  });

  it('saves the configured weekday and time together', async () => {
    vi.mocked(updateProjectInspectionTask).mockResolvedValue(task('first', '结构检查', 0));
    render(<ProjectAutomationPanel project={project} binding={null} supported calendarSupported />);
    const form = (await screen.findAllByLabelText('运行条件'))[0].closest('form')!;
    const editor = within(form);
    fireEvent.change(editor.getByLabelText('运行条件'), { target: { value: 'weekly' } });
    fireEvent.change(editor.getByLabelText('执行星期'), { target: { value: '3' } });
    fireEvent.change(editor.getByLabelText('执行时间（Agent 本机时间）'), { target: { value: '18:05' } });
    expect(updateProjectInspectionTask).not.toHaveBeenCalled();
    fireEvent.click(editor.getByRole('button', { name: '保存运行条件' }));
    await waitFor(() => expect(updateProjectInspectionTask).toHaveBeenCalledWith('first', { schedule: { kind: 'calendar', frequency: 'weekly', time: '18:05', weekday: 3 } }));
  });

  it('requests a pause and exposes resume while the current task is finishing', async () => {
    const running = { schemaVersion: 1 as const, state: 'running' as const, completed: 0, total: 3, currentTaskName: '结构检查' };
    vi.mocked(getProjectInspectionWorkflowStatus).mockResolvedValue(running);
    vi.mocked(controlProjectInspectionWorkflow).mockResolvedValueOnce({ ...running, state: 'pausing' }).mockResolvedValueOnce(running);
    render(<ProjectAutomationPanel project={project} binding={null} supported workflowControlSupported />);
    fireEvent.click(await screen.findByRole('button', { name: '暂停流程' }));
    expect(await screen.findByText(/等待当前任务结束后暂停/)).toBeVisible();
    expect(controlProjectInspectionWorkflow).toHaveBeenCalledWith(project.id, 'pause');
    fireEvent.click(screen.getByRole('button', { name: '继续流程' }));
    expect(await screen.findByRole('button', { name: '暂停流程' })).toBeVisible();
    expect(controlProjectInspectionWorkflow).toHaveBeenCalledWith(project.id, 'resume');
  });

  it('restores pause controls when reopening the page with a paused Agent workflow', async () => {
    vi.mocked(getProjectInspectionWorkflowStatus).mockResolvedValue({ schemaVersion: 1, state: 'paused', completed: 1, total: 3 });
    render(<ProjectAutomationPanel project={project} binding={null} supported workflowControlSupported />);
    expect(await screen.findByRole('button', { name: '继续流程' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '停止流程' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '启动 AI 流程' })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('已暂停 · 已处理 1/3');
  });

  it('creates a real AI task with a prompt and selected CLI', async () => {
    vi.mocked(createProjectInspectionTask).mockResolvedValue({ ...task('ai-task', '修复测试', 0), executor: 'ai', toolId: 'codex', prompt: '运行测试并修复失败' });
    render(<ProjectAutomationPanel project={project} binding={{ projectId: project.id, path: 'D:\\firmware', bindingId: 'binding-1', verifiedAt: '' }} supported />);

    fireEvent.change(await screen.findByRole('textbox', { name: 'AI 巡检任务名称' }), { target: { value: '修复测试' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'AI 巡检任务内容' }), { target: { value: '运行测试并修复失败' } });
    fireEvent.click(screen.getByRole('button', { name: '添加到流程' }));

    await waitFor(() => expect(createProjectInspectionTask).toHaveBeenCalledWith(expect.objectContaining({ projectId: project.id, bindingId: 'binding-1', executor: 'ai', toolId: 'codex', name: '修复测试', prompt: '运行测试并修复失败', accessMode: 'workspace-write' })));
  });

  it('shows the complete elapsed time of a scheduled inspection separately from scan time', async () => {
    vi.mocked(listProjectInspectionRuns).mockImplementation(async id => id === 'first' ? [{
      schemaVersion: 1, id: 'scheduled-run', taskId: id, projectId: project.id, taskName: '结构检查',
      trigger: 'schedule', state: 'passed', startedAt: '2026-12-14T00:00:00.000Z', endedAt: '2026-12-14T00:01:05.000Z',
      report: { changed: true, rootName: 'project', durationMs: 200, scanMode: 'standard', fileCount: 1, directoryCount: 1, sourceFileCount: 1, configFileCount: 0, artifactCount: 0, truncated: false, limitReasons: [], unscannedDirectoryCount: 0, warnings: [] },
    }] : []);
    render(<ProjectAutomationPanel project={project} binding={null} supported />);
    expect(await screen.findByText('运行时长：1 分 5 秒')).toBeVisible();
    expect(screen.getByText('扫描耗时 200 ms')).toBeVisible();
  });
});

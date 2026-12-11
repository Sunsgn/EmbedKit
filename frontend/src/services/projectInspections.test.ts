import { beforeEach, describe, expect, it, vi } from 'vitest';
import { agentRequest } from './agentClient';
import { cancelProjectInspectionWorkflow, createProjectInspectionTask, listProjectInspectionRuns, listProjectInspectionTasks, runProjectInspectionTask, runProjectInspectionWorkflow, updateProjectInspectionTask } from './projectInspections';

vi.mock('./agentClient', () => ({ agentRequest: vi.fn() }));

describe('project inspection agent service', () => {
  beforeEach(() => vi.clearAllMocks());

  it('uses project filters and bounded structured task bodies', async () => {
    vi.mocked(agentRequest).mockResolvedValueOnce({ schemaVersion: 1, tasks: Array() }).mockResolvedValueOnce({ id: 'task-1' }).mockResolvedValueOnce({ id: 'task-1' });
    await listProjectInspectionTasks('project a');
    expect(agentRequest).toHaveBeenNthCalledWith(1, '/api/project-inspections/tasks?projectId=project%20a');
    await createProjectInspectionTask({ projectId: 'p', bindingId: 'b', name: '巡检', enabled: true, scanMode: 'standard', schedule: { kind: 'manual' } });
    expect(JSON.parse(String(vi.mocked(agentRequest).mock.calls[1][1]?.body))).toMatchObject({ projectId: 'p', bindingId: 'b', schedule: { kind: 'manual' } });
    await updateProjectInspectionTask('task-1', { schedule: { kind: 'interval', intervalMinutes: 1440 } });
    expect(vi.mocked(agentRequest).mock.calls[2][0]).toBe('/api/project-inspections/tasks/task-1');
    await updateProjectInspectionTask('task-1', { workflowPosition: 2 });
    expect(JSON.parse(String(vi.mocked(agentRequest).mock.calls[3][1]?.body))).toEqual({ workflowPosition: 2 });
  });

  it('uses the long-running run endpoint and reads evidence history', async () => {
    vi.mocked(agentRequest).mockResolvedValueOnce({ id: 'run-1' }).mockResolvedValueOnce({ projectId: 'project a', state: 'passed', runs: Array() }).mockResolvedValueOnce({ cancelled: true }).mockResolvedValueOnce({ schemaVersion: 1, runs: Array() });
    await runProjectInspectionTask('task-1');
    expect(agentRequest).toHaveBeenNthCalledWith(1, '/api/project-inspections/tasks/task-1/runs', { method: 'POST' }, 135_000);
    await runProjectInspectionWorkflow('project a');
    expect(agentRequest).toHaveBeenNthCalledWith(2, '/api/project-inspections/workflows/project%20a/runs', { method: 'POST' }, 0);
    await cancelProjectInspectionWorkflow('project a');
    expect(agentRequest).toHaveBeenNthCalledWith(3, '/api/project-inspections/workflows/project%20a/runs', { method: 'DELETE' });
    await listProjectInspectionRuns('task-1');
    expect(agentRequest).toHaveBeenNthCalledWith(4, '/api/project-inspections/runs?taskId=task-1');
  });
});

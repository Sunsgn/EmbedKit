import { agentRequest } from './agentClient';
import { agentPaths } from '../application/agent/routes';

export type ProjectInspectionSchedule =
  | { kind: 'manual' }
  | { kind: 'interval'; intervalMinutes: number }
  | { kind: 'calendar'; frequency: 'daily'; time: string }
  | { kind: 'calendar'; frequency: 'weekly'; time: string; weekday: number };
export type ProjectInspectionState = 'running' | 'passed' | 'unchanged' | 'failed' | 'interrupted';
export type ProjectInspectionWorkflowAction = 'pause' | 'resume';
export interface ProjectInspectionWorkflowStatus {
  schemaVersion: 1;
  state: 'idle' | 'running' | 'pausing' | 'paused' | 'stopping';
  completed: number;
  total: number;
  currentTaskName?: string;
}

export interface ProjectInspectionTask {
  schemaVersion: 1;
  id: string;
  projectId: string;
  bindingId: string;
  name: string;
  enabled: boolean;
  scanMode: 'standard' | 'extended';
  executionCount?: number;
  schedule: ProjectInspectionSchedule;
  workflowOrder: number;
  executor?: 'scan' | 'ai';
  toolId?: string;
  prompt?: string;
  model?: string;
  accessMode?: 'read-only' | 'workspace-write' | 'elevated';
  idleTimeoutMs?: number;
  createdAt: string;
  updatedAt: string;
  nextRunAt?: string;
  lastRunAt?: string;
  lastFingerprint?: string;
}

export interface ProjectInspectionRun {
  schemaVersion: 1;
  id: string;
  taskId: string;
  projectId: string;
  taskName: string;
  trigger: 'manual' | 'schedule';
  state: ProjectInspectionState;
  startedAt: string;
  endedAt?: string;
  sourceFingerprint?: string;
  previousFingerprint?: string;
  report?: { changed: boolean; fingerprintBasis?: 'relative-path-size-mtime'; rootName: string; durationMs: number; scanMode: 'standard' | 'extended'; fileCount: number; directoryCount: number; sourceFileCount: number; configFileCount: number; artifactCount: number; truncated: boolean; limitReasons: Array<string>; unscannedDirectoryCount: number; warnings: Array<string> };
  aiResult?: { toolId: string; model?: string; accessMode: string; content: string; sessionId?: string };
  error?: { code: string; message: string };
  blockedByRunId?: string;
  blockedByTaskId?: string;
}

export const listProjectInspectionTasks = async (projectId: string) => (await agentRequest<{ schemaVersion: 1; tasks: Array<ProjectInspectionTask> }>(agentPaths.projectInspectionTasks(projectId))).tasks;
export const listProjectInspectionRuns = async (taskId: string) => (await agentRequest<{ schemaVersion: 1; runs: Array<ProjectInspectionRun> }>(agentPaths.projectInspectionRuns(taskId))).runs;
export const createProjectInspectionTask = (value: { projectId: string; bindingId: string; name: string; enabled: boolean; executor?: 'scan' | 'ai'; scanMode: 'standard' | 'extended'; executionCount?: number; schedule: ProjectInspectionSchedule; toolId?: string; prompt?: string; model?: string; accessMode?: 'read-only' | 'workspace-write' | 'elevated'; idleTimeoutMs?: number }) => agentRequest<ProjectInspectionTask>(agentPaths.projectInspectionTasks(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
export const updateProjectInspectionTask = (id: string, value: Partial<Pick<ProjectInspectionTask, 'name' | 'enabled' | 'scanMode' | 'executionCount' | 'schedule' | 'toolId' | 'prompt' | 'model' | 'accessMode' | 'idleTimeoutMs'>> & { workflowPosition?: number }) => agentRequest<ProjectInspectionTask>(agentPaths.projectInspectionTask(id), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
export const deleteProjectInspectionTask = (id: string) => agentRequest<{ deleted: boolean }>(agentPaths.projectInspectionTask(id), { method: 'DELETE' });
export const runProjectInspectionTask = (id: string) => agentRequest<ProjectInspectionRun>(agentPaths.projectInspectionTaskRuns(id), { method: 'POST' }, 135_000);
export const runProjectInspectionWorkflow = (projectId: string) => agentRequest<{ schemaVersion: 1; projectId: string; state: 'passed' | 'failed' | 'cancelled'; runs: Array<ProjectInspectionRun> }>(agentPaths.projectInspectionWorkflowRuns(projectId), { method: 'POST' }, 0);
export const cancelProjectInspectionWorkflow = (projectId: string) => agentRequest<{ cancelled: boolean }>(agentPaths.projectInspectionWorkflowRuns(projectId), { method: 'DELETE' });
export const getProjectInspectionWorkflowStatus = (projectId: string) => agentRequest<ProjectInspectionWorkflowStatus>(agentPaths.projectInspectionWorkflowControl(projectId));
export const controlProjectInspectionWorkflow = (projectId: string, action: ProjectInspectionWorkflowAction) => agentRequest<ProjectInspectionWorkflowStatus>(agentPaths.projectInspectionWorkflowControl(projectId), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) });

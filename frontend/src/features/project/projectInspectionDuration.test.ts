import { describe, expect, it } from 'vitest';
import type { ProjectInspectionRun } from '../../services/projectInspections';
import { inspectionRunDuration } from './projectInspectionDuration';

const run = (patch: Partial<ProjectInspectionRun> = {}): ProjectInspectionRun => ({
  schemaVersion: 1, id: 'run-1', taskId: 'task-1', projectId: 'project-1', taskName: '巡检',
  trigger: 'schedule', state: 'passed', startedAt: '2026-12-14T00:00:00.000Z', endedAt: '2026-12-14T00:01:05.000Z', ...patch,
});

describe('inspectionRunDuration', () => {
  it('uses persisted start and end times for scheduled and manual completed runs', () => {
    expect(inspectionRunDuration(run())).toBe('1 分 5 秒');
    expect(inspectionRunDuration(run({ trigger: 'manual', endedAt: '2026-12-14T00:00:00.500Z' }))).toBe('不足 1 秒');
  });

  it('shows approximate elapsed time while running', () => {
    expect(inspectionRunDuration(run({ state: 'running', endedAt: undefined }), Date.parse('2026-12-14T01:02:03.000Z'))).toBe('约 1 小时 2 分 3 秒');
  });

  it('does not invent a duration for blocked, interrupted, or damaged records', () => {
    expect(inspectionRunDuration(run({ state: 'failed', error: { code: 'PROJECT_INSPECTION_PREVIOUS_TASK_FAILED', message: 'blocked' } }))).toBe('未执行');
    expect(inspectionRunDuration(run({ state: 'interrupted' }))).toBe('未知（Agent 重启中断）');
    expect(inspectionRunDuration(run({ endedAt: undefined }))).toBe('未知（时间记录无效）');
    expect(inspectionRunDuration(run({ endedAt: '2026-12-13T23:59:59.000Z' }))).toBe('未知（时间记录无效）');
  });
});

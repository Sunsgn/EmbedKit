import type { ProjectInspectionRun } from '../../services/projectInspections';

function formatElapsed(milliseconds: number): string {
  if (milliseconds < 1000) return '不足 1 秒';
  const seconds = Math.floor(milliseconds / 1000);
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return [days && `${days} 天`, hours && `${hours} 小时`, minutes && `${minutes} 分`, `${rest} 秒`].filter(Boolean).join(' ');
}

export function inspectionRunDuration(run: ProjectInspectionRun, now = Date.now()): string {
  if (run.error?.code === 'PROJECT_INSPECTION_PREVIOUS_TASK_FAILED' || run.error?.code === 'PROJECT_INSPECTION_WORKFLOW_CANCELLED') return '未执行';
  if (run.state === 'interrupted') return '未知（Agent 重启中断）';
  const start = Date.parse(run.startedAt);
  const end = run.state === 'running' ? now : Date.parse(run.endedAt ?? '');
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '未知（时间记录无效）';
  return `${run.state === 'running' ? '约 ' : ''}${formatElapsed(end - start)}`;
}

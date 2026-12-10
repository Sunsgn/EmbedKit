import { beforeEach, describe, expect, it } from 'vitest';
import { createDebugTask, parseDebugResult, DEBUG_RESULT_SCHEMA } from './debugRouting';
import { DEBUG_ROUTING_STORAGE_KEY, deleteDebugRoutingHistory, listDebugRoutingHistory, saveDebugResultHistory, saveDebugTaskHistory } from './debugRoutingStorage';

const makeTask = (taskId = 'task-1') => createDebugTask({ taskId, routeId: 'build.failure', mode: 'quick', expected: '构建成功', actual: '链接失败', now: new Date('2026-12-10T00:00:00Z') });

beforeEach(() => localStorage.clear());

describe('debug routing history', () => {
  it('persists tasks and matching results while isolating damaged records', () => {
    const task = makeTask(); saveDebugTaskHistory(task);
    const result = parseDebugResult(JSON.stringify({ schema: DEBUG_RESULT_SCHEMA, version: 1, taskId: task.taskId, routeId: task.routeId, status: 'blocked', execution: { executor: 'human', tools: Array() }, identity: { deviceConfirmed: false, firmwareConfirmed: false, elfMatched: 'unknown' }, verifiedFacts: Array(), inferences: Array(), unknowns: [{ statement: '缺少链接日志', evidenceIds: Array(), verification: '导出完整构建日志' }], evidence: Array(), operations: Array(), cleanup: { attempted: false, probeReleased: 'not-applicable', targetFinalState: 'not-applicable' }, nextActions: ['导出日志'] }), task);
    saveDebugResultHistory(result);
    expect(listDebugRoutingHistory()).toMatchObject([{ task: { taskId: 'task-1' }, result: { status: 'blocked' } }]);
    localStorage.setItem(DEBUG_ROUTING_STORAGE_KEY, JSON.stringify({ schema: 'embedkit.debug-routing.history', version: 1, entries: [{ broken: true }, ...listDebugRoutingHistory()] }));
    expect(listDebugRoutingHistory()).toHaveLength(1);
  });

  it('does not attach results without their task and supports explicit deletion', () => {
    const task = makeTask(), raw = { schema: DEBUG_RESULT_SCHEMA, version: 1, taskId: task.taskId, routeId: task.routeId, status: 'not_executed', execution: { executor: 'human', tools: Array() }, identity: { deviceConfirmed: false, firmwareConfirmed: false, elfMatched: 'unknown' }, verifiedFacts: Array(), inferences: Array(), unknowns: Array(), evidence: Array(), operations: Array(), cleanup: { attempted: false, probeReleased: 'not-applicable', targetFinalState: 'not-applicable' }, nextActions: Array() };
    const result = parseDebugResult(JSON.stringify(raw), task);
    expect(() => saveDebugResultHistory(result)).toThrow('先导入任务');
    saveDebugTaskHistory(task); deleteDebugRoutingHistory(task.taskId);
    expect(listDebugRoutingHistory()).toEqual(Array());
  });

  it('degrades to an empty history when storage is malformed', () => {
    localStorage.setItem(DEBUG_ROUTING_STORAGE_KEY, '{broken');
    expect(listDebugRoutingHistory()).toEqual(Array());
  });
});

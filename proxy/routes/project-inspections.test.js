import assert from 'node:assert/strict';
import test from 'node:test';
import { registerProjectInspectionRoutes } from './project-inspections.js';

test('routes project filters and manual runs through the inspection service', async () => {
  const routes = Array(); const responses = Array(); const calls = Array();
  const service = {
    listTasks: async projectId => { calls.push(['list', projectId]); return Array(); },
    run: async taskId => { calls.push(['run', taskId]); return { id: 'run-1', state: 'passed' }; },
  };
  registerProjectInspectionRoutes({ register: route => routes.push(route) }, { jsonResponse: (_res, status, body) => responses.push({ status, body }), readBody: async () => ({}), service });
  await routes.find(route => route.id === 'project-inspections.tasks').handler({ res: {}, requestUrl: new URL('http://local/api/project-inspections/tasks?projectId=p1') });
  await routes.find(route => route.id === 'project-inspections.run-create').handler({ res: {}, match: ['', 'task-1'] });
  assert.deepEqual(calls, [['list', 'p1'], ['run', 'task-1']]);
  assert.equal(responses[0].status, 200); assert.equal(responses[1].status, 201);
});

test('returns structured inspection errors', async () => {
  const routes = Array(); let response;
  registerProjectInspectionRoutes({ register: route => routes.push(route) }, { jsonResponse: (_res, status, body) => { response = { status, body }; }, readBody: async () => ({}), service: { remove: async () => { throw Object.assign(new Error('任务运行中'), { code: 'PROJECT_INSPECTION_ALREADY_RUNNING', statusCode: 409 }); } } });
  await routes.find(route => route.id === 'project-inspections.task-delete').handler({ res: {}, match: ['', 'task-1'] });
  assert.deepEqual(response, { status: 409, body: { error: '任务运行中', code: 'PROJECT_INSPECTION_ALREADY_RUNNING' } });
});

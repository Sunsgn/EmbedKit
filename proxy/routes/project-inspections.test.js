import assert from 'node:assert/strict';
import test from 'node:test';
import { registerProjectInspectionRoutes } from './project-inspections.js';

test('routes project filters and manual runs through the inspection service', async () => {
  const routes = Array(); const responses = Array(); const calls = Array();
  const service = {
    listTasks: async projectId => { calls.push(['list', projectId]); return Array(); },
    run: async taskId => { calls.push(['run', taskId]); return { id: 'run-1', state: 'passed' }; },
    runWorkflow: async projectId => { calls.push(['workflow', projectId]); return { projectId, state: 'passed', runs: Array() }; },
    cancelWorkflow: async projectId => { calls.push(['cancel', projectId]); return true; },
  };
  registerProjectInspectionRoutes({ register: route => routes.push(route) }, { jsonResponse: (_res, status, body) => responses.push({ status, body }), readBody: async () => ({}), service });
  await routes.find(route => route.id === 'project-inspections.tasks').handler({ res: {}, requestUrl: new URL('http://local/api/project-inspections/tasks?projectId=p1') });
  await routes.find(route => route.id === 'project-inspections.run-create').handler({ res: {}, match: ['', 'task-1'] });
  await routes.find(route => route.id === 'project-inspections.workflow-run-create').handler({ res: {}, match: ['', 'project%201'] });
  await routes.find(route => route.id === 'project-inspections.workflow-run-cancel').handler({ res: {}, match: ['', 'project%201'] });
  assert.deepEqual(calls, [['list', 'p1'], ['run', 'task-1'], ['workflow', 'project 1'], ['cancel', 'project 1']]);
  assert.equal(responses[0].status, 200); assert.equal(responses[1].status, 201); assert.equal(responses[2].status, 201); assert.deepEqual(responses[3], { status: 200, body: { cancelled: true } });
});

test('returns structured inspection errors', async () => {
  const routes = Array(); let response;
  registerProjectInspectionRoutes({ register: route => routes.push(route) }, { jsonResponse: (_res, status, body) => { response = { status, body }; }, readBody: async () => ({}), service: { remove: async () => { throw Object.assign(new Error('任务运行中'), { code: 'PROJECT_INSPECTION_ALREADY_RUNNING', statusCode: 409 }); } } });
  await routes.find(route => route.id === 'project-inspections.task-delete').handler({ res: {}, match: ['', 'task-1'] });
  assert.deepEqual(response, { status: 409, body: { error: '任务运行中', code: 'PROJECT_INSPECTION_ALREADY_RUNNING' } });
});

test('exposes versioned workflow status and forwards pause actions', async () => {
  const routes = [], replies = [];
  registerProjectInspectionRoutes({ register: route => routes.push(route) }, {
    jsonResponse: (_res, status, body) => replies.push({ status, body }),
    readBody: async () => ({ action: 'pause' }),
    service: {
      getWorkflowStatus: async id => ({ schemaVersion: 1, projectId: id, state: 'running' }),
      controlWorkflow: async (id, action) => ({ schemaVersion: 1, projectId: id, state: action === 'pause' ? 'pausing' : 'running' }),
    },
  });
  for (const id of ['project-inspections.workflow-status', 'project-inspections.workflow-control']) await routes.find(route => route.id === id).handler({ req: {}, res: {}, match: ['', 'p%201'] });
  assert.deepEqual(replies.map(({ status, body }) => [status, body.schemaVersion, body.projectId, body.state]), [[200, 1, 'p 1', 'running'], [200, 1, 'p 1', 'pausing']]);
});

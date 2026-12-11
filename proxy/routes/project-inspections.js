const taskPath = /^\/api\/project-inspections\/tasks\/([0-9a-f-]+)$/i;
const runPath = /^\/api\/project-inspections\/tasks\/([0-9a-f-]+)\/runs$/i;
const workflowRunPath = /^\/api\/project-inspections\/workflows\/([^/]+)\/runs$/i;
const workflowControlPath = /^\/api\/project-inspections\/workflows\/([^/]+)\/control$/i;

export function registerProjectInspectionRoutes(router, { jsonResponse, readBody, service }) {
  const respondError = (res, error) => jsonResponse(res, error?.statusCode || 400, { error: error?.message || '工程巡检失败', code: error?.code || 'PROJECT_INSPECTION_ERROR' });
  router.register({ id: 'project-inspections.tasks', method: 'GET', path: '/api/project-inspections/tasks', handler: async ({ res, requestUrl }) => { try { jsonResponse(res, 200, { schemaVersion: 1, tasks: await service.listTasks(requestUrl.searchParams.get('projectId') || '') }); } catch (error) { respondError(res, error); } } });
  router.register({ id: 'project-inspections.task-create', method: 'POST', path: '/api/project-inspections/tasks', handler: async ({ req, res }) => { try { jsonResponse(res, 201, await service.create(await readBody(req))); } catch (error) { respondError(res, error); } } });
  router.register({ id: 'project-inspections.task-update', method: 'POST', path: taskPath, handler: async ({ req, res, match }) => { try { jsonResponse(res, 200, await service.update(match[1], await readBody(req))); } catch (error) { respondError(res, error); } } });
  router.register({ id: 'project-inspections.task-delete', method: 'DELETE', path: taskPath, handler: async ({ res, match }) => { try { jsonResponse(res, 200, { deleted: await service.remove(match[1]) }); } catch (error) { respondError(res, error); } } });
  router.register({ id: 'project-inspections.run-create', method: 'POST', path: runPath, handler: async ({ res, match }) => { try { jsonResponse(res, 201, await service.run(match[1])); } catch (error) { respondError(res, error); } } });
  router.register({ id: 'project-inspections.workflow-run-create', method: 'POST', path: workflowRunPath, handler: async ({ res, match }) => { try { jsonResponse(res, 201, await service.runWorkflow(decodeURIComponent(match[1]))); } catch (error) { respondError(res, error); } } });
  router.register({ id: 'project-inspections.workflow-run-cancel', method: 'DELETE', path: workflowRunPath, handler: async ({ res, match }) => { try { jsonResponse(res, 200, { cancelled: await service.cancelWorkflow(decodeURIComponent(match[1])) }); } catch (error) { respondError(res, error); } } });
  router.register({ id: 'project-inspections.workflow-status', method: 'GET', path: workflowControlPath, handler: async ({ res, match }) => { try { jsonResponse(res, 200, await service.getWorkflowStatus(decodeURIComponent(match[1]))); } catch (error) { respondError(res, error); } } });
  router.register({ id: 'project-inspections.workflow-control', method: 'POST', path: workflowControlPath, handler: async ({ req, res, match }) => { try { jsonResponse(res, 200, await service.controlWorkflow(decodeURIComponent(match[1]), (await readBody(req))?.action)); } catch (error) { respondError(res, error); } } });
  router.register({ id: 'project-inspections.runs', method: 'GET', path: '/api/project-inspections/runs', handler: async ({ res, requestUrl }) => { try { jsonResponse(res, 200, { schemaVersion: 1, runs: await service.listRuns(requestUrl.searchParams.get('taskId') || '') }); } catch (error) { respondError(res, error); } } });
}

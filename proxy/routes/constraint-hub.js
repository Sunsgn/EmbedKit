export function registerConstraintHubRoutes(router, { jsonResponse, readJsonBody, service }) {
  router.register({ id: 'constraints.status', method: 'GET', path: '/api/constraints/status', handler: async ({ res }) => jsonResponse(res, 200, { ...service.status(), packageStore: await service.packageStatus() }) });
  router.register({ id: 'constraints.self-test', method: 'POST', path: '/api/constraints/self-test', handler: async ({ res }) => { const result = await service.selfTest(); jsonResponse(res, result.status, result); } });
  router.register({ id: 'constraints.import-release', method: 'POST', path: '/api/constraints/releases/import', handler: async ({ req, res }) => {
    try { jsonResponse(res, 201, await service.importRelease(await readJsonBody(req))); }
    catch (error) {
      const status = error.code === 'confirmation-required' ? 400 : error.code === 'import-busy' ? 409 : ['registry-damaged', 'local-approval-unavailable'].includes(error.code) ? 503 : error.code === 'local-approval-required' ? 403 : 422;
      jsonResponse(res, status, { error: { code: error.code || 'import-failed', message: error.message } });
    }
  } });
  return router;
}

export function registerConstraintHubRoutes(router, { jsonResponse, service }) {
  router.register({ id: 'constraints.status', method: 'GET', path: '/api/constraints/status', handler: async ({ res }) => jsonResponse(res, 200, service.status()) });
  router.register({ id: 'constraints.self-test', method: 'POST', path: '/api/constraints/self-test', handler: async ({ res }) => { const result = await service.selfTest(); jsonResponse(res, result.status, result); } });
  return router;
}

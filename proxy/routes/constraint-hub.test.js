import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentRouter } from '../server/router.js';
import { registerConstraintHubRoutes } from './constraint-hub.js';

const dispatch = async (router, method, path, body) => { const res = {}, requestUrl = new URL(`http://localhost${path}`); const handled = await router.dispatch({ req: { method, body }, res, pathname: requestUrl.pathname, requestUrl }); return { handled, ...res }; };
const createRouter = service => registerConstraintHubRoutes(new AgentRouter(), { service, readJsonBody: async req => req.body, jsonResponse: (res, status, value) => { res.status = status; res.value = value; } });

test('exposes versioned read-only status and self-test routes', async () => {
  const service = { status: () => ({ schemaVersion: 1, readOnly: true, projectWrites: false }), packageStatus: async () => ({ state: 'ready', releaseCount: 0 }), selfTest: async () => ({ ok: false, status: 409, error: { code: 'candidate-preview-disabled' } }), importRelease: async value => ({ imported: true, confirmed: value.confirmed }) }, router = createRouter(service);
  const status = await dispatch(router, 'GET', '/api/constraints/status'); assert.equal(status.status, 200); assert.equal(status.value.projectWrites, false);
  const selfTest = await dispatch(router, 'POST', '/api/constraints/self-test'); assert.equal(selfTest.status, 409); assert.equal(selfTest.value.error.code, 'candidate-preview-disabled');
  const imported = await dispatch(router, 'POST', '/api/constraints/releases/import', { confirmed: true }); assert.equal(imported.status, 201); assert.equal(imported.value.imported, true);
  assert.equal((await dispatch(router, 'DELETE', '/api/constraints/status')).handled, false);
});

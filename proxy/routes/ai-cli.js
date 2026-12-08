const sessionPath = /^\/api\/ai-cli\/sessions\/([0-9a-f-]+)$/i;
const messagePath = /^\/api\/ai-cli\/sessions\/([0-9a-f-]+)\/messages$/i;

export function registerAiCliRoutes(router, { jsonResponse, readBody, service }) {
  router.register({ id: 'ai-cli.tools', method: 'GET', path: '/api/ai-cli/tools', handler: async ({ res }) => { try { jsonResponse(res, 200, await service.detectTools()); } catch (error) { jsonResponse(res, 500, { error: error.message }); } } });
  router.register({ id: 'ai-cli.sessions', method: 'POST', path: '/api/ai-cli/sessions', handler: async ({ req, res }) => { try { jsonResponse(res, 201, await service.createSession(await readBody(req))); } catch (error) { jsonResponse(res, error.statusCode || 400, { error: error.message, ...(error.code ? { code: error.code } : {}), ...(error.recoverable === undefined ? {} : { recoverable: error.recoverable }) }); } } });
  router.register({ id: 'ai-cli.session', method: 'GET', path: sessionPath, handler: async ({ res, match }) => { const session = service.getSession(match[1]); if (!session) { jsonResponse(res, 404, { error: 'AI CLI session not found' }); return; } jsonResponse(res, 200, service.publicSession(session)); } });
  router.register({ id: 'ai-cli.session-close', method: 'DELETE', path: sessionPath, handler: async ({ res, match }) => { service.close(match[1]); jsonResponse(res, 200, { closed: true }); } });
  router.register({ id: 'ai-cli.message', method: 'POST', path: messagePath, handler: async ({ req, res, match }) => { try { const body = await readBody(req); jsonResponse(res, 200, await service.sendMessage(match[1], body.prompt, body.idleTimeoutMs, body.accessMode)); } catch (error) { jsonResponse(res, error.statusCode || 400, { error: error.message, ...(error.code ? { code: error.code } : {}), ...(error.recoverable === undefined ? {} : { recoverable: error.recoverable }) }); } } });
  router.register({ id: 'ai-cli.message-cancel', method: 'DELETE', path: messagePath, handler: async ({ res, match }) => { jsonResponse(res, 200, { cancelled: service.cancel(match[1]) }); } });
}

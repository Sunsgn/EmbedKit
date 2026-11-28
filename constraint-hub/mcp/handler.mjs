import { ConstraintServiceError } from '../runtime/constraint-service.mjs';
import { bundledSchema } from '../validation/schema-validator.mjs';

export const CONSTRAINT_MCP_TOOLS = Object.freeze([
  { name: 'constraints_package_status', description: 'Return the active constraint package version, hash, trust and counts.', inputSchema: { type: 'object', additionalProperties: false } },
  { name: 'constraints_begin_task', description: 'Create a bounded task session and return mandatory and task-matched compact rules.', inputSchema: bundledSchema('task-request.schema.json') },
  { name: 'constraints_get_rule_details', description: 'Return full details for selected task rules, deduplicating unchanged details.', inputSchema: { type: 'object', additionalProperties: false, required: ['sessionId', 'ruleIds'], properties: { sessionId: { type: 'string' }, ruleIds: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string' } } } } },
  { name: 'constraints_get_task_page', description: 'Return the next bounded page of compact rules for an existing task session.', inputSchema: { type: 'object', additionalProperties: false, required: ['sessionId', 'cursor'], properties: { sessionId: { type: 'string', minLength: 1, maxLength: 200 }, cursor: { type: 'string', minLength: 1, maxLength: 256 } } } },
  { name: 'constraints_close_task', description: 'Close a task session and release its in-memory state.', inputSchema: { type: 'object', additionalProperties: false, required: ['sessionId'], properties: { sessionId: { type: 'string' } } } },
]);

function success(value, context) {
  return withTransportMetrics({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value }, context);
}

function failure(error, context) {
  const value = error instanceof ConstraintServiceError
    ? { code: error.code, message: error.message, details: error.details }
    : { code: 'internal-error', message: 'Constraint service failed safely', details: {} };
  return withTransportMetrics({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError: true }, context);
}

function withTransportMetrics(value, { transportMode = 'compatibility', boundary = null } = {}) {
  const contentBytes = Buffer.byteLength(value.content.map(item => item.text || '').join(''));
  const structuredContentBytes = Buffer.byteLength(JSON.stringify(value.structuredContent));
  let transportByteLength = 0;
  let result = value;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    result = { ...value, _meta: { constraintHubTransport: { mode: transportMode, contentBytes, structuredContentBytes, estimatedModelTokensCeiling: Math.ceil(contentBytes / 3), transportByteLength }, ...(boundary ? { constraintHubBoundary: boundary } : {}) } };
    const measured = Buffer.byteLength(JSON.stringify(result));
    if (measured === transportByteLength) break;
    transportByteLength = measured;
  }
  return result;
}

export function createConstraintMcpHandler(service, context = {}) {
  if (!service) throw new Error('Constraint service is required');
  return {
    listTools() { return { tools: CONSTRAINT_MCP_TOOLS }; },
    async callTool(name, args = {}) {
      try {
        if (name === 'constraints_package_status') return success(service.packageStatus(), context);
        if (name === 'constraints_begin_task') return success(service.beginTask(args), context);
        if (name === 'constraints_get_rule_details') return success(service.getRuleDetails(args), context);
        if (name === 'constraints_get_task_page') return success(service.getTaskPage(args), context);
        if (name === 'constraints_close_task') return success(service.closeTask(args), context);
        return failure(new ConstraintServiceError('unknown-tool', `Unknown constraint tool: ${name}`), context);
      } catch (error) { return failure(error, context); }
    },
  };
}

import { ConstraintServiceError } from '../runtime/constraint-service.mjs';

export const CONSTRAINT_MCP_TOOLS = Object.freeze([
  { name: 'constraints_package_status', description: 'Return the active constraint package version, hash, trust and counts.', inputSchema: { type: 'object', additionalProperties: false } },
  { name: 'constraints_begin_task', description: 'Create a bounded task session and return mandatory and task-matched compact rules.', inputSchema: { type: 'object', additionalProperties: false, required: ['task'], properties: { task: { type: 'string', maxLength: 20000 }, disciplines: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 100 } }, requestedDisciplines: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 100 } }, platform: { type: 'string', maxLength: 100 }, budgetProfile: { enum: ['economy', 'standard', 'extended'] }, artifacts: { type: 'array', maxItems: 50, items: { type: 'object' } }, hardware: { type: 'object' } } } },
  { name: 'constraints_get_rule_details', description: 'Return full details for selected task rules, deduplicating unchanged details.', inputSchema: { type: 'object', additionalProperties: false, required: ['sessionId', 'ruleIds'], properties: { sessionId: { type: 'string' }, ruleIds: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string' } } } } },
  { name: 'constraints_close_task', description: 'Close a task session and release its in-memory state.', inputSchema: { type: 'object', additionalProperties: false, required: ['sessionId'], properties: { sessionId: { type: 'string' } } } },
]);

function success(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
}

function failure(error) {
  const value = error instanceof ConstraintServiceError
    ? { code: error.code, message: error.message, details: error.details }
    : { code: 'internal-error', message: 'Constraint service failed safely', details: {} };
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError: true };
}

export function createConstraintMcpHandler(service) {
  if (!service) throw new Error('Constraint service is required');
  return {
    listTools() { return { tools: CONSTRAINT_MCP_TOOLS }; },
    async callTool(name, args = {}) {
      try {
        if (name === 'constraints_package_status') return success(service.packageStatus());
        if (name === 'constraints_begin_task') return success(service.beginTask(args));
        if (name === 'constraints_get_rule_details') return success(service.getRuleDetails(args));
        if (name === 'constraints_close_task') return success(service.closeTask(args));
        return failure(new ConstraintServiceError('unknown-tool', `Unknown constraint tool: ${name}`));
      } catch (error) { return failure(error); }
    },
  };
}

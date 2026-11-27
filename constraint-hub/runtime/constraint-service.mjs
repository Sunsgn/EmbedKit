import { randomUUID } from 'node:crypto';
import { canonicalJson, sha256 } from '../compiler/index.mjs';

const BUDGET_PROFILES = new Set(['economy', 'standard', 'extended']);
const COVERAGE = new Set(['complete', 'conditional', 'conflict', 'insufficient', 'invalid']);

export class ConstraintServiceError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ConstraintServiceError';
    this.code = code;
    this.details = details;
  }
}

function byteLength(value) {
  return Buffer.byteLength(canonicalJson(value));
}

function withByteLength(value) {
  let measured = 0, result = { ...value, byteLength: 0 };
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const next = byteLength(result);
    if (next === measured) return result;
    measured = next;
    result = { ...value, byteLength: measured };
  }
  return result;
}

function withSessionMetrics(value, previousBytes) {
  let measured = 0, delivered = previousBytes;
  let result = { ...value, byteLength: 0, sessionBytesDelivered: previousBytes };
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const next = byteLength(result);
    const nextDelivered = previousBytes + next;
    if (next === measured && nextDelivered === delivered) return result;
    measured = next; delivered = nextDelivered;
    result = { ...value, byteLength: measured, sessionBytesDelivered: delivered };
  }
  return result;
}

function boundedStrings(value, name, maxItems = 50, maxLength = 500) {
  if (!Array.isArray(value) || value.length > maxItems || value.some(item => typeof item !== 'string' || item.length > maxLength)) {
    throw new ConstraintServiceError('invalid-request', `${name} must be a bounded string array`);
  }
  return [...new Set(value.map(item => item.trim()).filter(Boolean))];
}

function normalizeTask(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ConstraintServiceError('invalid-request', 'Task request must be an object');
  if (typeof value.task !== 'string' || !value.task.trim() || value.task.length > 20_000) throw new ConstraintServiceError('invalid-request', 'task is required and must not exceed 20000 characters');
  const budgetProfile = value.budgetProfile || 'standard';
  if (!BUDGET_PROFILES.has(budgetProfile)) throw new ConstraintServiceError('invalid-request', 'Unknown budget profile');
  const platform = typeof value.platform === 'string' && value.platform.trim() ? value.platform.trim().toLowerCase() : 'unknown';
  return {
    task: value.task.trim(),
    disciplines: boundedStrings(value.disciplines || [], 'disciplines', 20, 100).map(item => item.toLowerCase()),
    platform,
    budgetProfile,
  };
}

function publicRule(rule) {
  const { clauses, compact, ...metadata } = rule;
  return { ...metadata, clauses, compact };
}

export function createConstraintService({
  manifest,
  knowledgeIndex,
  ruleCards,
  now = Date.now,
  createId = randomUUID,
  maxSessions = 32,
  sessionTtlMs = 2 * 60 * 60 * 1000,
} = {}) {
  if (!manifest?.packageId || !manifest?.packageSha256) throw new ConstraintServiceError('invalid-package', 'Compiled package manifest is required');
  if (!Array.isArray(knowledgeIndex?.rules) || !Array.isArray(ruleCards?.rules)) throw new ConstraintServiceError('invalid-package', 'Compiled knowledge index and rule cards are required');
  for (const profile of BUDGET_PROFILES) {
    const budget = manifest.budgets?.[profile];
    if (!budget || !['singleResponseBytes', 'sessionBytes', 'maxRulesPerResponse', 'maxCursorBytes', 'maxErrorBytes'].every(key => Number.isInteger(budget[key]) && budget[key] > 0)) {
      throw new ConstraintServiceError('invalid-package', `Invalid ${profile} response budget`);
    }
    if (budget.sessionBytes < budget.singleResponseBytes) throw new ConstraintServiceError('invalid-package', `${profile} session budget must cover one response`);
  }
  const rules = new Map(knowledgeIndex.rules.map(rule => [rule.id, rule]));
  const cards = new Map(ruleCards.rules.map(card => [card.ruleId, card]));
  if (rules.size !== knowledgeIndex.rules.length || cards.size !== ruleCards.rules.length) throw new ConstraintServiceError('invalid-package', 'Duplicate compiled rule ids');
  for (const id of rules.keys()) if (!cards.has(id)) throw new ConstraintServiceError('invalid-package', `Missing compact card for ${id}`);
  const sessions = new Map();

  function expireSessions() {
    const timestamp = now();
    for (const [id, session] of sessions) if (session.expiresAt <= timestamp) sessions.delete(id);
  }

  function session(id) {
    expireSessions();
    const value = sessions.get(id);
    if (!value) throw new ConstraintServiceError('session-missing', 'Task session is missing or expired');
    return value;
  }

  function dependencyClosure(ids) {
    const selected = new Set(ids);
    const pending = [...selected];
    while (pending.length) {
      const id = pending.pop();
      for (const dependency of rules.get(id)?.requires || []) {
        if (!rules.has(dependency)) throw new ConstraintServiceError('invalid-package', `${id} requires missing rule ${dependency}`);
        if (!selected.has(dependency)) { selected.add(dependency); pending.push(dependency); }
      }
    }
    return selected;
  }

  function route(task) {
    const lowered = task.task.toLowerCase();
    const matched = new Set();
    for (const rule of rules.values()) {
      if (rule.status !== 'published') continue;
      if (rule.severity === 'blocking') { matched.add(rule.id); continue; }
      const scopes = rule.platformScope.map(item => item.toLowerCase());
      const platformMatch = task.platform === 'unknown' || !scopes.length || scopes.includes('platform-independent') || scopes.includes('unknown') || scopes.includes(task.platform);
      if (!platformMatch) continue;
      const triggerMatch = rule.triggers.some(trigger => lowered.includes(trigger.toLowerCase()));
      const disciplineMatch = task.disciplines.some(discipline => rule.disciplines.map(item => item.toLowerCase()).includes(discipline));
      if (triggerMatch || disciplineMatch) matched.add(rule.id);
    }
    const selected = dependencyClosure(matched);
    const ordered = [...selected].sort((left, right) => {
      const priority = (rules.get(right)?.priority || 0) - (rules.get(left)?.priority || 0);
      return priority || (left < right ? -1 : left > right ? 1 : 0);
    });
    const conflicts = [];
    for (const id of ordered) {
      for (const other of rules.get(id).conflictsWith || []) if (selected.has(other) && id < other) conflicts.push([id, other]);
    }
    const nonCoreMatches = ordered.filter(id => rules.get(id).severity !== 'blocking');
    let coverageStatus = conflicts.length ? 'conflict' : task.platform === 'unknown' || !nonCoreMatches.length ? 'conditional' : 'complete';
    if (!COVERAGE.has(coverageStatus)) coverageStatus = 'invalid';
    return { ordered, conflicts, coverageStatus, unknownDisciplines: !nonCoreMatches.length ? ['task-classification'] : task.platform === 'unknown' ? ['platform'] : [] };
  }

  function packageStatus() {
    return {
      schemaVersion: 1,
      packageId: manifest.packageId,
      packageVersion: manifest.packageVersion,
      packageSha256: manifest.packageSha256,
      trustStatus: manifest.trustStatus,
      ruleCount: rules.size,
      lessonCount: knowledgeIndex.lessons?.length || 0,
      capabilities: ['constraints.read'],
    };
  }

  function beginTask(input) {
    expireSessions();
    if (sessions.size >= maxSessions) throw new ConstraintServiceError('session-limit', `At most ${maxSessions} active sessions are allowed`);
    const task = normalizeTask(input);
    const routed = route(task);
    const budget = manifest.budgets[task.budgetProfile];
    const selectedCards = routed.ordered.map(id => cards.get(id));
    const id = createId();
    const createdAt = now();
    const response = withByteLength({
      schemaVersion: 1,
      sessionId: id,
      packageId: manifest.packageId,
      packageVersion: manifest.packageVersion,
      packageSha256: manifest.packageSha256,
      constraintWorkflowStatus: routed.coverageStatus === 'complete' ? 'plan-required' : 'blocked',
      constraintComplianceAchieved: false,
      coverageStatus: routed.coverageStatus,
      routingConfidence: routed.coverageStatus === 'complete' ? 'high' : routed.coverageStatus === 'conditional' ? 'medium' : 'low',
      mandatoryRuleIds: routed.ordered.filter(ruleId => rules.get(ruleId).severity === 'blocking'),
      matchedRuleIds: routed.ordered,
      excludedRuleIds: [],
      exclusionReasons: {},
      unknownDisciplines: routed.unknownDisciplines,
      conflicts: routed.conflicts,
      ruleCards: selectedCards,
      omittedRuleIds: [],
      nextCursor: null,
    });
    const responseBytes = response.byteLength;
    if (selectedCards.length > budget.maxRulesPerResponse || responseBytes > budget.singleResponseBytes) {
      const blocked = withByteLength({
        schemaVersion: 1,
        sessionId: id,
        packageVersion: manifest.packageVersion,
        packageSha256: manifest.packageSha256,
        constraintWorkflowStatus: 'blocked',
        constraintComplianceAchieved: false,
        coverageStatus: 'insufficient',
        status: 'budget-insufficient',
        requiredAction: '提高预算或缩小任务范围',
        requiredBytes: responseBytes,
        budgetBytes: budget.singleResponseBytes,
        mandatoryRuleIds: response.mandatoryRuleIds,
      });
      const blockedBytes = blocked.byteLength;
      if (blockedBytes > budget.maxErrorBytes) throw new ConstraintServiceError('invalid-package', 'Budget error response exceeds maxErrorBytes');
      sessions.set(id, { id, task, state: 'blocked', selected: new Set(routed.ordered), delivered: new Map(), bytesDelivered: blockedBytes, createdAt, expiresAt: createdAt + sessionTtlMs });
      return blocked;
    }
    const delivered = new Map(selectedCards.map(card => [card.ruleId, sha256(canonicalJson(card))]));
    sessions.set(id, { id, task, state: 'plan-required', selected: new Set(routed.ordered), delivered, bytesDelivered: responseBytes, createdAt, expiresAt: createdAt + sessionTtlMs });
    return response;
  }

  function getRuleDetails(input) {
    if (!input || typeof input !== 'object') throw new ConstraintServiceError('invalid-request', 'Rule detail request must be an object');
    const current = session(input.sessionId);
    if (current.state === 'blocked') throw new ConstraintServiceError('workflow-blocked', 'Blocked task sessions cannot request rule details');
    const requested = boundedStrings(input.ruleIds || [], 'ruleIds', 20, 100);
    if (!requested.length) throw new ConstraintServiceError('invalid-request', 'At least one rule id is required');
    for (const id of requested) if (!current.selected.has(id)) throw new ConstraintServiceError('rule-out-of-scope', `${id} is not part of this task session`);
    const unchangedRuleIds = [], details = [], pendingDelivered = [];
    for (const id of requested) {
      const rule = publicRule(rules.get(id));
      const hash = sha256(canonicalJson(rule));
      if (current.delivered.get(`detail:${id}`) === hash) unchangedRuleIds.push(id);
      else { details.push({ ...rule, sha256: hash }); pendingDelivered.push([`detail:${id}`, hash]); }
    }
    const response = withSessionMetrics({ schemaVersion: 1, sessionId: current.id, details, unchangedRuleIds, nextCursor: null }, current.bytesDelivered);
    const responseBytes = response.byteLength;
    const budget = manifest.budgets[current.task.budgetProfile];
    if (responseBytes > budget.singleResponseBytes || current.bytesDelivered + responseBytes > budget.sessionBytes) {
      throw new ConstraintServiceError('budget-insufficient', 'Rule detail response exceeds the task budget', { responseBytes, remainingBytes: Math.max(0, budget.sessionBytes - current.bytesDelivered) });
    }
    for (const [key, hash] of pendingDelivered) current.delivered.set(key, hash);
    current.bytesDelivered += responseBytes;
    return response;
  }

  function closeTask(input) {
    if (!input || typeof input.sessionId !== 'string') throw new ConstraintServiceError('invalid-request', 'sessionId is required');
    const existed = sessions.delete(input.sessionId);
    return { schemaVersion: 1, sessionId: input.sessionId, closed: existed };
  }

  return { packageStatus, beginTask, getRuleDetails, closeTask, activeSessionCount: () => { expireSessions(); return sessions.size; } };
}

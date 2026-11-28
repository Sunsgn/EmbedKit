import { randomUUID } from 'node:crypto';
import { canonicalJson, sha256 } from '../compiler/index.mjs';
import { rawSignal, routingProfile as defaultRoutingProfile, signalMatches } from '../routing/profile.mjs';
import { validate } from '../validation/schema-validator.mjs';

const BUDGET_PROFILES = new Set(['economy', 'standard', 'extended']);
const COVERAGE = new Set(['complete', 'conditional', 'conflict', 'insufficient', 'invalid']);
const PARSE_STATUSES = new Set(['parsed', 'partial', 'unsupported', 'invalid']);
const ARTIFACT_SOURCES = new Set(['user-file', 'eda-export', 'measurement', 'imported']);
const SEVERITY_RANK = Object.freeze({ unknown: 0, low: 1, medium: 2, high: 3, critical: 4 });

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

function normalizeTask(value, routingProfile) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ConstraintServiceError('invalid-request', 'Task request must be an object');
  let requestBytes;
  try { requestBytes = Buffer.byteLength(JSON.stringify(value)); }
  catch { throw new ConstraintServiceError('invalid-request', 'Task request must be JSON serializable'); }
  if (requestBytes > 131_072) throw new ConstraintServiceError('invalid-request', 'Task request exceeds 131072 bytes');
  const contract = validate('task-request.schema.json', value);
  if (!contract.valid) throw new ConstraintServiceError('invalid-request', 'Task request does not match the versioned contract', { errors: contract.errors });
  if (typeof value.task !== 'string' || !value.task.trim() || value.task.length > 20_000) throw new ConstraintServiceError('invalid-request', 'task is required and must not exceed 20000 characters');
  const budgetProfile = value.budgetProfile || 'standard';
  if (!BUDGET_PROFILES.has(budgetProfile)) throw new ConstraintServiceError('invalid-request', 'Unknown budget profile');
  const platform = typeof value.platform === 'string' && value.platform.trim() ? value.platform.trim().toLowerCase() : 'unknown';
  const requestedDisciplines = boundedStrings(value.requestedDisciplines || value.disciplines || [], 'requestedDisciplines', 20, 100).map(item => item.toLowerCase());
  if (value.hardware !== undefined && (!value.hardware || typeof value.hardware !== 'object' || Array.isArray(value.hardware))) throw new ConstraintServiceError('invalid-request', 'hardware must be an object');
  if (!Array.isArray(value.artifacts || [] ) || (value.artifacts || []).length > 50) throw new ConstraintServiceError('invalid-request', 'artifacts must be a bounded array');
  const artifacts = (value.artifacts || []).map((artifact, index) => {
    if (!artifact || typeof artifact !== 'object' || typeof artifact.id !== 'string' || typeof artifact.type !== 'string' || typeof artifact.format !== 'string') throw new ConstraintServiceError('invalid-request', `artifacts[${index}] is invalid`);
    if (!Object.hasOwn(routingProfile.artifactDisciplines, artifact.type) || !ARTIFACT_SOURCES.has(artifact.source) || !/^[a-fA-F0-9]{64}$/.test(artifact.sha256 || '') || !Number.isSafeInteger(artifact.byteLength) || artifact.byteLength < 0 || !PARSE_STATUSES.has(artifact.parseStatus) || typeof artifact.capturedAt !== 'string' || !Number.isFinite(Date.parse(artifact.capturedAt))) throw new ConstraintServiceError('invalid-request', `artifacts[${index}] has invalid evidence metadata`);
    return { ...artifact, limitations: boundedStrings(artifact.limitations || [], `artifacts[${index}].limitations`), unknowns: boundedStrings(artifact.unknowns || [], `artifacts[${index}].unknowns`) };
  });
  if (new Set(artifacts.map(artifact => artifact.id)).size !== artifacts.length) throw new ConstraintServiceError('invalid-request', 'artifact ids must be unique');
  const detectedDisciplines = new Set();
  const routingEvidence = [];
  for (const [discipline, signals] of Object.entries(routingProfile.signals)) {
    for (const signal of signals) if (signalMatches(value.task, signal)) {
      detectedDisciplines.add(discipline);
      routingEvidence.push({ kind: 'discipline', discipline, source: 'task-text', signal: signal.value, confidence: 'deterministic' });
      break;
    }
  }
  for (const artifact of artifacts) for (const discipline of routingProfile.artifactDisciplines[artifact.type] || []) {
    detectedDisciplines.add(discipline);
    routingEvidence.push({ kind: 'discipline', discipline, source: 'artifact', artifactId: artifact.id, signal: artifact.type, confidence: artifact.parseStatus === 'parsed' ? 'deterministic' : 'conditional' });
  }
  const pendingClosure = [...detectedDisciplines];
  while (pendingClosure.length) {
    const source = pendingClosure.shift();
    for (const discipline of routingProfile.closure[source] || []) if (!detectedDisciplines.has(discipline)) {
      detectedDisciplines.add(discipline); pendingClosure.push(discipline);
      routingEvidence.push({ kind: 'discipline', discipline, source: 'closure', signal: source, confidence: 'deterministic' });
    }
  }
  const declaredClasses = boundedStrings(value.hardware?.hazardAssessment?.userDeclaredClasses || [], 'hardware.hazardAssessment.userDeclaredClasses', 20, 100).map(item => item.toLowerCase());
  if (declaredClasses.some(item => !Object.hasOwn(routingProfile.hazards, item) && item !== 'unknown')) throw new ConstraintServiceError('invalid-request', 'Unknown hardware hazard class');
  const riskEvidence = value.hardware?.riskEvidence || [];
  if (new Set(riskEvidence.map(evidence => evidence.id)).size !== riskEvidence.length) throw new ConstraintServiceError('invalid-request', 'hardware risk evidence ids must be unique');
  const artifactsById = new Map(artifacts.map(artifact => [artifact.id, artifact]));
  for (const evidence of riskEvidence) {
    if (evidence.artifactId && (!artifactsById.has(evidence.artifactId) || artifactsById.get(evidence.artifactId).parseStatus !== 'parsed')) {
      throw new ConstraintServiceError('invalid-request', `risk evidence ${evidence.id} references a missing or incomplete artifact`);
    }
  }
  const detectedClasses = [];
  for (const [hazard, definition] of Object.entries(routingProfile.hazards)) {
    const signal = definition.signals.find(candidate => signalMatches(value.task, candidate));
    if (signal) {
      detectedClasses.push(hazard);
      routingEvidence.push({ kind: 'hazard', hazardClass: hazard, source: 'task-text', signal: signal.value, confidence: 'deterministic' });
    }
  }
  for (const evidence of riskEvidence.filter(item => item.assessmentResult === 'supports')) {
    if (!detectedClasses.includes(evidence.hazardClass)) detectedClasses.push(evidence.hazardClass);
    routingEvidence.push({ kind: 'hazard', hazardClass: evidence.hazardClass, source: 'risk-evidence', evidenceId: evidence.id, signal: evidence.evidenceType, confidence: 'deterministic' });
  }
  const hazardClasses = [...new Set([...detectedClasses, ...declaredClasses])];
  const severities = hazardClasses.map(item => item === 'unknown' ? 'unknown' : routingProfile.hazards[item].severity);
  const effectiveSeverity = severities.reduce((highest, severity) => SEVERITY_RANK[severity] > SEVERITY_RANK[highest] ? severity : highest, 'unknown');
  const hardwareDetected = detectedDisciplines.has('hardware') || requestedDisciplines.some(item => ['hardware', 'pcb', 'bom'].includes(item)) || riskEvidence.length > 0;
  const completeEvidence = riskEvidence.filter(evidence => evidence.assessmentResult === 'supports' && evidence.quantities.some(quantity => Number.isFinite(quantity.minimum) && Number.isFinite(quantity.maximum)));
  const effectiveClasses = hazardClasses.filter(item => item !== 'unknown' && (routingProfile.hazards[item]?.severity || 'unknown') === effectiveSeverity);
  const assessmentEvidence = completeEvidence.filter(evidence => effectiveClasses.includes(evidence.hazardClass));
  const assessmentStatus = !hardwareDetected ? 'unassessed' : assessmentEvidence.length ? `assessed-${effectiveSeverity}` : 'evidence-insufficient';
  const unresolvedHazard = hardwareDetected && (assessmentStatus === 'evidence-insufficient' || hazardClasses.includes('unknown'));
  const hazardAssessment = {
    detectedClasses,
    userDeclaredClasses: declaredClasses,
    effectiveSeverity,
    assessmentStatus,
    evidenceIds: assessmentEvidence.map(evidence => evidence.id),
    triggerRuleIds: [],
    manualApprovalRequired: SEVERITY_RANK[effectiveSeverity] >= SEVERITY_RANK.high || unresolvedHazard,
    unresolved: unresolvedHazard,
  };
  return {
    task: value.task.trim(),
    requestedDisciplines,
    detectedDisciplines: [...detectedDisciplines],
    disciplines: [...new Set([...requestedDisciplines, ...detectedDisciplines])],
    artifacts,
    riskEvidence,
    routingEvidence,
    hazardAssessment,
    platform,
    budgetProfile,
  };
}

function publicRule(rule) {
  const { clauses, compact, ...metadata } = rule;
  return { ...metadata, clauses, compact };
}

function workflowDecision(routed, hazardAssessment) {
  if (routed.coverageStatus === 'conflict') {
    return { constraintWorkflowStatus: 'blocked', requiredGate: { type: 'conflict-resolution', reasonCodes: ['constraint-rule-conflict'] }, knowledgeAccess: 'allowed' };
  }
  if (hazardAssessment.manualApprovalRequired) {
    const reasonCodes = hazardAssessment.unresolved ? ['hardware-hazard-unresolved'] : ['hardware-hazard-approval-required'];
    return { constraintWorkflowStatus: 'blocked', requiredGate: { type: 'manual-approval', reasonCodes }, knowledgeAccess: 'allowed' };
  }
  if (routed.coverageStatus === 'conditional') {
    return { constraintWorkflowStatus: 'blocked', requiredGate: { type: 'task-clarification', reasonCodes: ['constraint-coverage-conditional'] }, knowledgeAccess: 'allowed' };
  }
  return { constraintWorkflowStatus: 'plan-required', requiredGate: { type: 'plan-review', reasonCodes: [] }, knowledgeAccess: 'allowed' };
}

function assertTaskResponse(value) {
  const contract = validate('task-route-response.schema.json', value);
  if (!contract.valid) throw new ConstraintServiceError('invalid-package', 'Task route response violates its versioned contract', { errors: contract.errors });
  return value;
}

export function createConstraintService({
  manifest,
  knowledgeIndex,
  ruleCards,
  routingProfile = defaultRoutingProfile,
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
      if (rule.activationScope === 'global') { matched.add(rule.id); continue; }
      if (rule.activationScope === 'dependency-only') continue;
      const scopes = rule.platformScope.map(item => item.toLowerCase());
      const platformMatch = task.platform === 'unknown' || !scopes.length || scopes.includes('platform-independent') || scopes.includes('unknown') || scopes.includes(task.platform);
      if (!platformMatch) continue;
      const triggerMatch = rule.triggers.some(trigger => signalMatches(lowered, rawSignal(trigger)));
      const disciplineMatch = task.disciplines.some(discipline => rule.disciplines.map(item => item.toLowerCase()).includes(discipline));
      if (triggerMatch || disciplineMatch) matched.add(rule.id);
    }
    const selected = dependencyClosure(matched);
    const ordered = [...selected].sort((left, right) => {
      const priority = (rules.get(right)?.priority || 0) - (rules.get(left)?.priority || 0);
      return priority || (left < right ? -1 : left > right ? 1 : 0);
    });
    const conflicts = [], conflictKeys = new Set();
    for (const id of ordered) {
      for (const other of rules.get(id).conflictsWith || []) {
        if (!selected.has(other)) continue;
        const pair = [id, other].sort();
        const key = pair.join('\0');
        if (!conflictKeys.has(key)) { conflictKeys.add(key); conflicts.push(pair); }
      }
    }
    const nonCoreMatches = ordered.filter(id => rules.get(id).activationScope !== 'global');
    let coverageStatus = conflicts.length ? 'conflict' : task.platform === 'unknown' || !nonCoreMatches.length ? 'conditional' : 'complete';
    if (!COVERAGE.has(coverageStatus)) coverageStatus = 'invalid';
    const unknownDisciplines = !nonCoreMatches.length ? ['task-classification'] : task.platform === 'unknown' ? ['platform'] : [];
    if (task.artifacts.some(artifact => artifact.parseStatus !== 'parsed')) unknownDisciplines.push('artifact-parsing');
    if (task.hazardAssessment.unresolved) unknownDisciplines.push('hardware-hazard');
    if (unknownDisciplines.length && coverageStatus === 'complete') coverageStatus = 'conditional';
    return { ordered, conflicts, coverageStatus, unknownDisciplines: [...new Set(unknownDisciplines)] };
  }

  function packageStatus() {
    return {
      schemaVersion: 1,
      packageId: manifest.packageId,
      packageVersion: manifest.packageVersion,
      packageSha256: manifest.packageSha256,
      sourcePackageSha256: manifest.sourcePackageSha256 || null,
      runtimeBundleSha256: manifest.runtimeBundleSha256 || null,
      trustStatus: manifest.trustStatus,
      ruleCount: rules.size,
      lessonCount: knowledgeIndex.lessons?.length || 0,
      capabilities: ['constraints.read'],
    };
  }

  function createCursorToken(budget) {
    const token = `cursor-${createId()}`;
    if (Buffer.byteLength(token) > budget.maxCursorBytes) throw new ConstraintServiceError('invalid-package', 'Generated cursor exceeds maxCursorBytes');
    return token;
  }

  function beginTask(input) {
    expireSessions();
    if (sessions.size >= maxSessions) throw new ConstraintServiceError('session-limit', `At most ${maxSessions} active sessions are allowed`);
    const task = normalizeTask(input, routingProfile);
    const routed = route(task);
    task.hazardAssessment.triggerRuleIds = routed.ordered.filter(id => (rules.get(id).disciplines || []).some(discipline => ['hardware', 'pcb', 'bom'].includes(discipline.toLowerCase())));
    const budget = manifest.budgets[task.budgetProfile];
    const mandatoryRuleIds = routed.ordered.filter(ruleId => rules.get(ruleId).severity === 'blocking');
    const optionalRuleIds = routed.ordered.filter(ruleId => rules.get(ruleId).severity !== 'blocking');
    const id = createId();
    const createdAt = now();
    const decision = workflowDecision(routed, task.hazardAssessment);
    const pageRuleIds = [...mandatoryRuleIds, ...optionalRuleIds.slice(0, Math.max(0, budget.maxRulesPerResponse - mandatoryRuleIds.length))];
    const omittedRuleIds = optionalRuleIds.slice(Math.max(0, budget.maxRulesPerResponse - mandatoryRuleIds.length));
    let nextCursor = omittedRuleIds.length ? createCursorToken(budget) : null;
    const responseValue = () => withByteLength({
      schemaVersion: 1,
      sessionId: id,
      packageId: manifest.packageId,
      packageVersion: manifest.packageVersion,
      packageSha256: manifest.packageSha256,
      sourcePackageSha256: manifest.sourcePackageSha256 || null,
      runtimeBundleSha256: manifest.runtimeBundleSha256 || null,
      constraintWorkflowStatus: decision.constraintWorkflowStatus,
      requiredGate: decision.requiredGate,
      knowledgeAccess: decision.knowledgeAccess,
      constraintComplianceAchieved: false,
      coverageStatus: routed.coverageStatus,
      routingCoverageStatus: routed.coverageStatus,
      routingConfidence: routed.coverageStatus === 'complete' ? 'high' : routed.coverageStatus === 'conditional' ? 'medium' : 'low',
      mandatoryRuleIds,
      matchedRuleIds: routed.ordered,
      excludedRuleIds: [],
      exclusionReasons: {},
      unknownDisciplines: routed.unknownDisciplines,
      conflicts: routed.conflicts,
      requestedDisciplines: task.requestedDisciplines,
      detectedDisciplines: task.detectedDisciplines,
      routingEvidence: task.routingEvidence,
      hazardAssessment: task.hazardAssessment,
      ruleCards: pageRuleIds.map(ruleId => cards.get(ruleId)),
      omittedRuleIds,
      nextCursor,
    });
    let response = responseValue();
    while (response.byteLength > budget.singleResponseBytes && pageRuleIds.length > mandatoryRuleIds.length) {
      omittedRuleIds.unshift(pageRuleIds.pop());
      if (!nextCursor) nextCursor = createCursorToken(budget);
      response = responseValue();
    }
    const responseBytes = response.byteLength;
    if (mandatoryRuleIds.length > budget.maxRulesPerResponse || responseBytes > budget.singleResponseBytes) {
      const blocked = withByteLength({
        schemaVersion: 1,
        sessionId: id,
        packageVersion: manifest.packageVersion,
        packageSha256: manifest.packageSha256,
        sourcePackageSha256: manifest.sourcePackageSha256 || null,
        runtimeBundleSha256: manifest.runtimeBundleSha256 || null,
        constraintWorkflowStatus: 'blocked',
        requiredGate: { type: 'budget-increase', reasonCodes: ['response-budget-insufficient'] },
        knowledgeAccess: 'limited',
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
      return assertTaskResponse(blocked);
    }
    const delivered = new Map(pageRuleIds.map(ruleId => [ruleId, sha256(canonicalJson(cards.get(ruleId)))]));
    const cursors = new Map();
    if (nextCursor) cursors.set(nextCursor, [...omittedRuleIds]);
    sessions.set(id, { id, task, state: decision.constraintWorkflowStatus, knowledgeAccess: decision.knowledgeAccess, selected: new Set(routed.ordered), delivered, cursors, bytesDelivered: responseBytes, createdAt, expiresAt: createdAt + sessionTtlMs });
    return assertTaskResponse(response);
  }

  function getTaskPage(input) {
    if (!input || typeof input.sessionId !== 'string' || typeof input.cursor !== 'string') throw new ConstraintServiceError('invalid-request', 'sessionId and cursor are required');
    const current = session(input.sessionId);
    if (current.knowledgeAccess !== 'allowed') throw new ConstraintServiceError('knowledge-access-limited', 'This task session cannot request additional rule pages');
    const remaining = current.cursors?.get(input.cursor);
    if (!remaining) throw new ConstraintServiceError('cursor-invalid', 'Task page cursor is invalid, expired, or already used');
    const budget = manifest.budgets[current.task.budgetProfile];
    const pageRuleIds = remaining.slice(0, budget.maxRulesPerResponse);
    const omittedRuleIds = remaining.slice(pageRuleIds.length);
    let nextCursor = omittedRuleIds.length ? createCursorToken(budget) : null;
    const responseValue = () => withSessionMetrics({ schemaVersion: 1, sessionId: current.id, ruleIds: pageRuleIds, ruleCards: pageRuleIds.map(id => cards.get(id)), omittedRuleIds, nextCursor }, current.bytesDelivered);
    let response = responseValue();
    while ((response.byteLength > budget.singleResponseBytes || current.bytesDelivered + response.byteLength > budget.sessionBytes) && pageRuleIds.length > 1) {
      omittedRuleIds.unshift(pageRuleIds.pop());
      if (!nextCursor) nextCursor = createCursorToken(budget);
      response = responseValue();
    }
    if (!pageRuleIds.length || response.byteLength > budget.singleResponseBytes || current.bytesDelivered + response.byteLength > budget.sessionBytes) {
      throw new ConstraintServiceError('budget-insufficient', 'Task page response exceeds the remaining session budget', { responseBytes: response.byteLength, remainingBytes: Math.max(0, budget.sessionBytes - current.bytesDelivered) });
    }
    const contract = validate('task-page-response.schema.json', response);
    if (!contract.valid) throw new ConstraintServiceError('invalid-package', 'Task page response violates its versioned contract', { errors: contract.errors });
    current.cursors.delete(input.cursor);
    if (nextCursor) current.cursors.set(nextCursor, [...omittedRuleIds]);
    for (const ruleId of pageRuleIds) current.delivered.set(ruleId, sha256(canonicalJson(cards.get(ruleId))));
    current.bytesDelivered += response.byteLength;
    return response;
  }

  function getRuleDetails(input) {
    if (!input || typeof input !== 'object') throw new ConstraintServiceError('invalid-request', 'Rule detail request must be an object');
    const current = session(input.sessionId);
    if (current.knowledgeAccess !== 'allowed') throw new ConstraintServiceError('knowledge-access-limited', 'This task session cannot request additional rule details');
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

  return { packageStatus, beginTask, getTaskPage, getRuleDetails, closeTask, activeSessionCount: () => { expireSessions(); return sessions.size; } };
}

export const createConstraintServiceForTesting = createConstraintService;

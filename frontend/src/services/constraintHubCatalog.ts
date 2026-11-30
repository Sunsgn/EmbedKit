import manifestJson from '../../../constraint-hub/manifest.json';
import baselineJson from '../../../constraint-hub/migration/authoritative-baseline.json';
import proposalsJson from '../../../constraint-hub/migration/hardware-id-proposals.json';
import representativeJson from '../../../constraint-hub/migration/representative-map.json';
import fullRuleMapJson from '../../../constraint-hub/migration/full-rule-map.json';
import routingJson from '../../../constraint-hub/routing/routing-profile.json';

export interface ConstraintRuleSummary {
  id: string;
  heading: string;
  requirement: string;
  severity: 'blocking' | 'required' | 'recommended';
  activationScope: string;
  disciplines: string[];
  triggers: string[];
  sourcePath: string;
  verificationSummary: string[];
  platformScope: string[];
}

export interface ConstraintRoutePreview {
  disciplines: string[];
  rules: ConstraintRuleSummary[];
  matchedSignals: Array<{ discipline: string; signal: string }>;
}

interface RoutingSignal { value: string; match: 'word' | 'phrase' }

const manifest = manifestJson as typeof manifestJson;
const baseline = baselineJson as typeof baselineJson;
const representative = representativeJson as unknown as { rules: ConstraintRuleSummary[]; referenceOnly: Array<{ path: string; reason: string }>; reviewCases: Array<{ id: string; request: { task: string }; expectedIncludes: string[]; expectedExcludes: string[] }> };
const routing = routingJson as unknown as { disciplines: string[]; signals: Record<string, RoutingSignal[]>; closure: Record<string, string[]> };
const proposals = proposalsJson as typeof proposalsJson;

export const constraintHubCatalog = Object.freeze({ manifest, baseline, representative, routing, proposals });
export const fullCandidateRuleCount = representative.rules.length + fullRuleMapJson.rules.length;

export const constraintDisciplineLabels: Record<string, string> = {
  core: '通用与授权', software: '嵌入式软件', hardware: '电子硬件', pcb: 'PCB', bom: 'BOM', manufacturing: '生产制造', verification: '验证交付',
  'task-state': '任务状态', 'risk-governance': '风险治理', 'constraint-governance': '约束治理', 'data-freshness': '数据新鲜度',
};

function normalize(value: string) {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasNonAscii(value: string) {
  return [...value].some(character => character.charCodeAt(0) > 0x7f);
}

export function constraintSignalMatches(text: string, signal: RoutingSignal) {
  const normalizedText = normalize(text), normalizedSignal = normalize(signal.value);
  if (signal.match === 'phrase' && hasNonAscii(normalizedSignal)) return normalizedText.includes(normalizedSignal);
  const expression = escapeRegExp(normalizedSignal).replace(/\s+/g, '\\s+');
  return new RegExp(`(^|[^a-z0-9_])${expression}(?=$|[^a-z0-9_])`, 'u').test(normalizedText);
}

function expandDisciplines(initial: Set<string>) {
  const queue = [...initial];
  while (queue.length) for (const dependency of routing.closure[queue.shift()!] ?? []) if (!initial.has(dependency)) { initial.add(dependency); queue.push(dependency); }
  return initial;
}

export function previewConstraintRoute(task: string): ConstraintRoutePreview {
  const matchedSignals: ConstraintRoutePreview['matchedSignals'] = [];
  const disciplines = new Set<string>();
  for (const [discipline, signals] of Object.entries(routing.signals)) for (const signal of signals) if (constraintSignalMatches(task, signal)) {
    disciplines.add(discipline);
    matchedSignals.push({ discipline, signal: signal.value });
  }
  expandDisciplines(disciplines);
  const rules = representative.rules.filter(rule => rule.activationScope === 'global' || rule.triggers.some(trigger => constraintSignalMatches(task, { value: trigger, match: hasNonAscii(trigger) || trigger.includes(' ') ? 'phrase' : 'word' })) || rule.disciplines.some(discipline => disciplines.has(discipline)));
  return { disciplines: [...disciplines], rules, matchedSignals };
}

export function estimatedTokens(byteBudget: number) {
  return Math.ceil(byteBudget / 3);
}

import { SHA256 } from 'crypto-es';
import type { PortableConstraintIntent } from '../../types/product';

export const CONSTRAINT_INTENT_SCHEMA = 'embedkit.constraint-integration-intent' as const;
export const CONSTRAINT_CONFIG_CONTRACT_RANGE = '^1.0.0';

function canonical(value: unknown): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return null;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, canonical(item)]));
}

const digestPayload = (value: Omit<PortableConstraintIntent, 'intentDigest'>) => SHA256(JSON.stringify(canonical(value))).toString().toLowerCase();

export function createPortableConstraintIntent(adapters: PortableConstraintIntent['adapters'] = []): PortableConstraintIntent {
  const payload = { schema: CONSTRAINT_INTENT_SCHEMA, schemaVersion: 1 as const, configContractRange: CONSTRAINT_CONFIG_CONTRACT_RANGE, adapters: [...adapters].sort((left, right) => left.id.localeCompare(right.id)), releasePolicy: 'formal-only' as const };
  return { ...payload, intentDigest: digestPayload(payload) };
}

export function parsePortableConstraintIntent(value: unknown): PortableConstraintIntent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  if (source.schema !== CONSTRAINT_INTENT_SCHEMA || source.schemaVersion !== 1 || source.releasePolicy !== 'formal-only' || typeof source.configContractRange !== 'string' || source.configContractRange.length > 100 || !Array.isArray(source.adapters) || source.adapters.length > 16 || typeof source.intentDigest !== 'string') return null;
  const adapters = source.adapters.map(item => item && typeof item === 'object' && !Array.isArray(item) && typeof (item as { id?: unknown }).id === 'string' && typeof (item as { versionRange?: unknown }).versionRange === 'string' ? { id: (item as { id: string }).id.slice(0, 100), versionRange: (item as { versionRange: string }).versionRange.slice(0, 100) } : null);
  if (adapters.some(item => item === null) || new Set(adapters.map(item => item!.id)).size !== adapters.length) return null;
  const payload = { schema: CONSTRAINT_INTENT_SCHEMA, schemaVersion: 1 as const, configContractRange: source.configContractRange, adapters: adapters as PortableConstraintIntent['adapters'], releasePolicy: 'formal-only' as const };
  const intentDigest = source.intentDigest.toLowerCase();
  return /^[a-f0-9]{64}$/.test(intentDigest) && digestPayload(payload) === intentDigest ? { ...payload, intentDigest } : null;
}

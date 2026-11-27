import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validate } from '../validation/schema-validator.mjs';
import { validateRoutingProfileSemantics } from './profile-validation.mjs';

const raw = JSON.parse(readFileSync(fileURLToPath(new URL('./routing-profile.json', import.meta.url)), 'utf8'));
const contract = validate('routing-profile.schema.json', raw);
if (!contract.valid) throw new Error(`Invalid routing profile: ${JSON.stringify(contract.errors)}`);

const semanticErrors = validateRoutingProfileSemantics(raw);
if (semanticErrors.length) throw new Error(`Invalid routing profile semantics: ${semanticErrors.join('; ')}`);

export const routingProfile = Object.freeze(raw);

export function normalizeRoutingText(value) {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function signalMatches(text, signal) {
  const normalizedText = normalizeRoutingText(text);
  const normalizedSignal = normalizeRoutingText(signal.value);
  if (signal.match === 'phrase' && /[^\x00-\x7F]/.test(normalizedSignal)) return normalizedText.includes(normalizedSignal);
  const expression = escapeRegExp(normalizedSignal).replace(/\s+/g, '\\s+');
  return new RegExp(`(^|[^a-z0-9_])${expression}(?=$|[^a-z0-9_])`, 'u').test(normalizedText);
}

export function rawSignal(value) {
  return { value, match: /[^\x00-\x7F]/.test(value) ? 'phrase' : value.includes(' ') ? 'phrase' : 'word' };
}

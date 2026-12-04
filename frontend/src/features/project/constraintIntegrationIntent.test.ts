import { describe, expect, it } from 'vitest';
import { createPortableConstraintIntent, parsePortableConstraintIntent } from './constraintIntegrationIntent';

describe('portable constraint integration intent', () => {
  it('creates stable path-free formal-only bytes', () => {
    const left = createPortableConstraintIntent([{ id: 'codex', versionRange: '^1' }, { id: 'claude-code', versionRange: '^2' }]);
    const right = createPortableConstraintIntent([{ id: 'claude-code', versionRange: '^2' }, { id: 'codex', versionRange: '^1' }]);
    expect(left).toEqual(right); expect(left.intentDigest).toMatch(/^[a-f0-9]{64}$/); expect(JSON.stringify(left)).not.toMatch(/[A-Z]:\\|\/home\//);
  });

  it('rejects tampering, duplicate adapters, and preview escalation', () => {
    const value = createPortableConstraintIntent();
    expect(parsePortableConstraintIntent(value)).toEqual(value);
    expect(parsePortableConstraintIntent({ ...value, configContractRange: '*' })).toBeNull();
    expect(parsePortableConstraintIntent({ ...value, releasePolicy: 'allow-preview' })).toBeNull();
    expect(parsePortableConstraintIntent({ ...value, adapters: [{ id: 'x', versionRange: '1' }, { id: 'x', versionRange: '1' }] })).toBeNull();
  });
});

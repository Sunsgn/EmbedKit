import { describe, expect, it } from 'vitest';
import { constraintHubCatalog, constraintSignalMatches, estimatedTokens, fullCandidateRuleCount, previewConstraintRoute } from './constraintHubCatalog';

describe('constraint hub browser catalog', () => {
  it('uses the authoritative internal manifests without inventing release status', () => {
    expect(constraintHubCatalog.manifest.packageVersion).toBe('0.4.0-alpha.2');
    expect(constraintHubCatalog.manifest.trustStatus).toBe('untrusted-local');
    expect(constraintHubCatalog.baseline).toMatchObject({ fileCount: 98, markdownCount: 86 });
    expect(constraintHubCatalog.representative.rules).toHaveLength(10);
    expect(constraintHubCatalog.proposals.status).toBe('adopted-candidate');
    expect(fullCandidateRuleCount).toBe(25);
  });

  it('keeps word matching bounded and supports Chinese phrases', () => {
    expect(constraintSignalMatches('firmware driver', { value: 'driver', match: 'word' })).toBe(true);
    expect(constraintSignalMatches('webdriver utility', { value: 'driver', match: 'word' })).toBe(false);
    expect(constraintSignalMatches('审核硬件原理图', { value: '原理图', match: 'phrase' })).toBe(true);
  });

  it.each(constraintHubCatalog.representative.reviewCases)('matches reviewed route $id', reviewCase => {
    const ids = previewConstraintRoute(reviewCase.request.task).rules.map(rule => rule.id);
    expect(ids).toEqual(expect.arrayContaining(reviewCase.expectedIncludes));
    for (const excluded of reviewCase.expectedExcludes) expect(ids).not.toContain(excluded);
  });

  it('uses the same conservative byte-to-token ceiling as the internal transport', () => {
    expect(estimatedTokens(6144)).toBe(2048);
  });
});

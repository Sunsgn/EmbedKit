import { describe, expect, it } from 'vitest';
import { buildToolboxUrl, getToolboxReturnTo, normalizeToolboxCategory, normalizeToolboxQuery, TOOLBOX_QUERY_MAX_LENGTH } from './toolboxRoute';

describe('toolbox route state', () => {
  it('normalizes public URL filters', () => {
    expect(normalizeToolboxCategory('calculation')).toBe('calculation');
    expect(normalizeToolboxCategory('invalid')).toBe('all');
    expect(normalizeToolboxQuery('x'.repeat(100))).toHaveLength(TOOLBOX_QUERY_MAX_LENGTH);
    expect(buildToolboxUrl('calculation', 'DMA')).toBe('/toolbox?category=calculation&q=DMA');
  });

  it('accepts only a validated toolbox catalog return target', () => {
    expect(getToolboxReturnTo({ returnTo: '/toolbox?category=calculation&q=DMA' })).toBe('/toolbox?category=calculation&q=DMA');
    expect(getToolboxReturnTo(undefined)).toBe('/toolbox');
    expect(getToolboxReturnTo({ returnTo: '/communication' })).toBe('/toolbox');
    expect(getToolboxReturnTo({ returnTo: 'https://example.com/toolbox' })).toBe('/toolbox');
    expect(getToolboxReturnTo({ returnTo: '/toolbox?unexpected=true' })).toBe('/toolbox');
  });
});

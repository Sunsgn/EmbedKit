import { describe, expect, it } from 'vitest';
import { navSections } from './appNavigation';

describe('application navigation', () => {
  it('keeps the constraint hub out of the left navigation', () => {
    expect(navSections.flatMap(section => section.items).some(item => item.path === '/constraints')).toBe(false);
  });
});

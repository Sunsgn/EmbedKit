import { describe, expect, it } from 'vitest';
import { navSections } from './appNavigation';

describe('application navigation', () => {
  it('exposes the constraint hub as an independent module', () => {
    expect(navSections.flatMap(section => section.items).find(item => item.path === '/constraints')).toMatchObject({ label: '嵌入式开发约束' });
  });
});

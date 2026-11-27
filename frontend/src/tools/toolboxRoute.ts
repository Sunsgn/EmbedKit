import type { ToolCategory } from './types';

export type ToolboxCategory = ToolCategory | 'all';

export const TOOLBOX_QUERY_MAX_LENGTH = 80;

export const toolboxCategories: ReadonlyArray<{ id: ToolboxCategory; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'conversion', label: '转换' },
  { id: 'protocol', label: '协议' },
  { id: 'calculation', label: '计算' },
  { id: 'firmware', label: '固件' },
  { id: 'analysis', label: '分析' },
];

const categoryIds = new Set<ToolboxCategory>(toolboxCategories.map(item => item.id));

export function normalizeToolboxCategory(value: string | null): ToolboxCategory {
  return value && categoryIds.has(value as ToolboxCategory) ? value as ToolboxCategory : 'all';
}

export function normalizeToolboxQuery(value: string | null): string {
  return (value ?? '').slice(0, TOOLBOX_QUERY_MAX_LENGTH);
}

export function buildToolboxUrl(category: ToolboxCategory, query: string): string {
  const params = new URLSearchParams();
  if (category !== 'all') params.set('category', category);
  const normalizedQuery = normalizeToolboxQuery(query);
  if (normalizedQuery) params.set('q', normalizedQuery);
  const search = params.toString();
  return search ? `/toolbox?${search}` : '/toolbox';
}

export function getToolboxReturnTo(state: unknown): string {
  if (!state || typeof state !== 'object' || !('returnTo' in state)) return '/toolbox';
  const returnTo = (state as { returnTo?: unknown }).returnTo;
  if (typeof returnTo !== 'string' || !returnTo.startsWith('/toolbox')) return '/toolbox';

  try {
    const url = new URL(returnTo, 'https://embedkit.local');
    if (url.origin !== 'https://embedkit.local' || url.pathname !== '/toolbox' || url.hash) return '/toolbox';
    for (const key of url.searchParams.keys()) if (key !== 'category' && key !== 'q') return '/toolbox';
    return buildToolboxUrl(normalizeToolboxCategory(url.searchParams.get('category')), normalizeToolboxQuery(url.searchParams.get('q')));
  } catch {
    return '/toolbox';
  }
}

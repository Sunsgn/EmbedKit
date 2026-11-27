import { describe, expect, it } from 'vitest';
import { toolRegistry, validateToolRegistry } from './registry';

describe('tool registry', () => {
  it('uses stable unique ids and the supported contract version', () => {
    expect(toolRegistry).toHaveLength(25);
    expect(validateToolRegistry()).toEqual([]);
    expect(toolRegistry.find(tool => tool.id === 'battery-budget')).toMatchObject({
      version: '1.0.0',
      category: 'calculation',
      requiresAgent: false,
    });
    expect(toolRegistry.find(tool => tool.id === 'i2c-budget')).toMatchObject({
      version: '1.0.0',
      category: 'calculation',
      requiresAgent: false,
    });
    expect(toolRegistry.find(tool => tool.id === 'dma-budget')).toMatchObject({
      version: '1.0.0',
      category: 'calculation',
      requiresAgent: false,
    });
    expect(toolRegistry.find(tool => tool.id === 'interrupt-budget')).toMatchObject({
      version: '1.0.0',
      category: 'calculation',
      requiresAgent: false,
    });
  });

  it('reports duplicate ids without affecting the production registry', () => {
    expect(validateToolRegistry([toolRegistry[0], toolRegistry[0]])).toContain('number: duplicate tool id');
  });
});

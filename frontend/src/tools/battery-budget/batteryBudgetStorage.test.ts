import { describe, expect, it } from 'vitest';
import { type BatteryBudgetInput } from './batteryBudget';
import { BATTERY_STORAGE_KEY, BATTERY_STORAGE_SCHEMA, deleteBatteryBudgetPreset, importBatteryBudgetInput, listBatteryBudgetPresets, saveBatteryBudgetPreset } from './batteryBudgetStorage';

const value = (): BatteryBudgetInput => ({ name: '方案', targetRuntimeDays: 30, pack: { cellCapacityAh: 1, cellNominalVoltageV: 3.7, cellLowSocVoltageV: 3.2, deviceMinimumVoltageV: 2.8, cellResistanceMaximumOhm: 0.1, seriesCells: 1, parallelCells: 1, monthlySelfDischargeFraction: 0, capacityFactors: [] }, rails: [], loads: [{ id: 'load', name: '负载', inputMode: 'battery-current', contributionMode: 'total-state', exclusiveGroupId: 'mode', schedule: { kind: 'continuous' }, currentTypicalA: 0.001, currentMaximumA: 0.002 }], peakScenarios: [{ id: 'peak', name: '峰值', loadIds: ['load'] }] });

describe('battery budget storage', () => {
  it('saves, updates, lists, deletes, and clones valid configurations', async () => {
    const storage = localStorage; storage.clear(); const input = value(), first = await saveBatteryBudgetPreset('现场节点', input, storage); input.loads[0].name = '外部修改';
    expect(listBatteryBudgetPresets(storage)[0]).toMatchObject({ id: first.id, name: '现场节点', input: { loads: [{ name: '负载' }] } });
    await saveBatteryBudgetPreset('现场节点 v2', value(), storage, first.id); expect(listBatteryBudgetPresets(storage)).toHaveLength(1); expect(listBatteryBudgetPresets(storage)[0].name).toBe('现场节点 v2');
    deleteBatteryBudgetPreset(first.id, storage); expect(listBatteryBudgetPresets(storage)).toEqual([]);
  });
  it('migrates a version zero envelope and isolates damaged storage', () => {
    localStorage.setItem(BATTERY_STORAGE_KEY, JSON.stringify({ schema: BATTERY_STORAGE_SCHEMA, version: 0, presets: [{ id: 'old', name: '旧方案', updatedAt: '2026-01-01', config: value() }, { broken: true }] }));
    expect(listBatteryBudgetPresets(localStorage)).toMatchObject([{ id: 'old', input: { name: '方案' } }]);
    localStorage.setItem(BATTERY_STORAGE_KEY, '{broken'); expect(listBatteryBudgetPresets(localStorage)).toEqual([]);
  });
  it('imports standalone input or exported evidence and rejects incompatible JSON', () => {
    expect(importBatteryBudgetInput(value())).toMatchObject({ name: '方案' });
    expect(importBatteryBudgetInput({ toolId: 'battery-budget', input: value() })).toMatchObject({ loads: [{ id: 'load' }] });
    expect(() => importBatteryBudgetInput({ toolId: 'other' })).toThrow('不包含兼容');
  });
  it('rejects invalid values before saving and reports storage quota errors', async () => {
    const invalid = value(); invalid.loads[0].currentTypicalA = -1;
    await expect(saveBatteryBudgetPreset('错误', invalid, localStorage)).rejects.toThrow('有限数');
    const storage = { getItem: () => null, setItem: () => { throw new DOMException('quota', 'QuotaExceededError'); } } as unknown as Storage;
    await expect(saveBatteryBudgetPreset('配额', value(), storage)).rejects.toThrow('存储空间可能不足');
  });
});

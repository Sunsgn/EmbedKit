import { describe, expect, it } from 'vitest';
import { analyzeBatteryBudget, batteryInputDigest, BATTERY_MAX_LOADS, type BatteryBudgetInput } from './batteryBudget';

const baseInput = (): BatteryBudgetInput => ({
  name: '低功耗节点', targetRuntimeDays: 180,
  pack: { cellCapacityAh: 2, cellNominalVoltageV: 3.7, cellLowSocVoltageV: 3.3, deviceMinimumVoltageV: 3, cellResistanceTypicalOhm: 0.2, cellResistanceMaximumOhm: 0.5, seriesCells: 1, parallelCells: 1, monthlySelfDischargeFraction: 0.01, capacityFactors: [{ id: 'temperature', label: '温度', typical: 0.95, minimum: 0.8 }] },
  rails: [{ id: 'rail-3v3', name: '3V3', kind: 'dc-dc', outputVoltageV: 3.3, efficiencyTypical: 0.9, efficiencyMinimum: 0.8, quiescentCurrentTypicalA: 0.00001, quiescentCurrentMaximumA: 0.00002, enabledFraction: 1 }],
  loads: [
    { id: 'sleep', name: '睡眠', inputMode: 'battery-current', contributionMode: 'total-state', exclusiveGroupId: 'mode', schedule: { kind: 'duty', fraction: 0.99 }, currentTypicalA: 0.00001, currentMaximumA: 0.00002 },
    { id: 'radio', name: '无线发送', inputMode: 'rail-current', railId: 'rail-3v3', contributionMode: 'total-state', exclusiveGroupId: 'mode', schedule: { kind: 'duty', fraction: 0.01 }, currentTypicalA: 0.08, currentMaximumA: 0.12 },
  ],
  peakScenarios: [{ id: 'tx-peak', name: '无线峰值', loadIds: ['radio'] }],
});

describe('battery budget domain', () => {
  it('calculates rated energy, derated runtime, load shares, and a reproducible digest', async () => {
    const input = baseInput(), result = await analyzeBatteryBudget(input);
    expect(result).toMatchObject({ schemaVersion: 1, algorithmId: 'battery-energy-budget', overallStatus: expect.stringMatching(/passed|marginal|failed/) });
    expect(result.result).toMatchObject({ packNominalVoltageV: 3.7, ratedCapacityAh: 2, ratedEnergyWh: 7.4, typicalCapacityFactor: 0.95, minimumCapacityFactor: 0.8 });
    expect(result.result.loads[0]).toMatchObject({ id: 'radio' });
    expect(result.result.typicalRuntime.days).toBeGreaterThan(result.result.worstRuntime.days);
    expect(result.inputDigest).toHaveLength(64);
    expect(result.inputDigest).toBe(await batteryInputDigest(input));
  });

  it('accounts for rail quiescent current once and uses minimum converter efficiency for worst case', async () => {
    const result = await analyzeBatteryBudget(baseInput());
    expect(result.result.typicalRailEnergyWhPerDay).toBeCloseTo(3.7 * 0.00001 * 24);
    expect(result.result.worstRailEnergyWhPerDay).toBeCloseTo(3.7 * 0.00002 * 24);
    expect(result.result.worstDailyEnergyWh).toBeGreaterThan(result.result.typicalDailyEnergyWh);
  });

  it('scales pack voltage, capacity, and resistance for series and parallel cells', async () => {
    const input = baseInput(); input.pack.seriesCells = 2; input.pack.parallelCells = 4; input.pack.deviceMinimumVoltageV = 5.8;
    const result = await analyzeBatteryBudget(input), peak = result.result.peakScenarios[0];
    expect(result.result).toMatchObject({ packNominalVoltageV: 7.4, ratedCapacityAh: 8, ratedEnergyWh: 59.2 });
    expect(peak.loadedVoltageV).not.toBeNull();
    expect(peak.loadedVoltageV!).toBeLessThan(6.6);
  });

  it('fails a peak scenario below device cutoff and reports missing peak evidence as unknown', async () => {
    const failed = baseInput(); failed.pack.deviceMinimumVoltageV = 3.29; failed.pack.cellResistanceMaximumOhm = 1;
    expect((await analyzeBatteryBudget(failed)).findings).toContainEqual(expect.objectContaining({ code: 'battery.peak_voltage_below_cutoff', status: 'failed' }));
    const unknown = baseInput(); delete unknown.pack.cellResistanceMaximumOhm;
    expect((await analyzeBatteryBudget(unknown)).findings).toContainEqual(expect.objectContaining({ code: 'battery.peak_evidence_missing', status: 'unknown' }));
  });

  it('makes runtime monotonically worse when load current increases', async () => {
    const low = baseInput(), high = baseInput(); high.loads[1].currentTypicalA *= 2; high.loads[1].currentMaximumA *= 2;
    expect((await analyzeBatteryBudget(high)).result.typicalRuntime.days).toBeLessThan((await analyzeBatteryBudget(low)).result.typicalRuntime.days);
  });

  it('rejects overlapping exclusive states, invalid references, duplicate IDs, and resource overflow', async () => {
    const overlap = baseInput(); overlap.loads[0].schedule = { kind: 'duty', fraction: 0.8 }; overlap.loads[1].schedule = { kind: 'duty', fraction: 0.3 };
    await expect(analyzeBatteryBudget(overlap)).rejects.toThrow('超过 100%');
    const missingRail = baseInput(); missingRail.loads[1].railId = 'missing';
    await expect(analyzeBatteryBudget(missingRail)).rejects.toThrow('缺少有效电源轨');
    const duplicate = baseInput(); duplicate.loads.push({ ...duplicate.loads[0] });
    await expect(analyzeBatteryBudget(duplicate)).rejects.toThrow('重复 ID');
    const tooMany = baseInput(); tooMany.loads = Array.from({ length: BATTERY_MAX_LOADS + 1 }, (_, index) => ({ ...tooMany.loads[0], id: `load-${index}` }));
    await expect(analyzeBatteryBudget(tooMany)).rejects.toThrow(`最多 ${BATTERY_MAX_LOADS}`);
  });

  it('marks incomplete exclusive timelines unknown and rejects ambiguous peak scenarios', async () => {
    const incomplete = baseInput(); incomplete.loads[0].schedule = { kind: 'duty', fraction: 0.5 };
    expect((await analyzeBatteryBudget(incomplete)).findings).toContainEqual(expect.objectContaining({ code: 'battery.exclusive_group_unmodeled_time', status: 'unknown' }));
    const duplicatePeak = baseInput(); duplicatePeak.peakScenarios[0].loadIds = ['radio', 'radio'];
    await expect(analyzeBatteryBudget(duplicatePeak)).rejects.toThrow('存在重复负载');
    const emptyPeak = baseInput(); emptyPeak.peakScenarios[0].loadIds = [];
    await expect(analyzeBatteryBudget(emptyPeak)).rejects.toThrow('至少需要一个负载');
  });

  it('rejects invalid efficiency, factor ordering, and events longer than a day', async () => {
    const efficiency = baseInput(); efficiency.rails[0].efficiencyMinimum = 1.1;
    await expect(analyzeBatteryBudget(efficiency)).rejects.toThrow('最低效率');
    const factor = baseInput(); factor.pack.capacityFactors[0] = { id: 'bad', label: '错误降额', typical: 0.7, minimum: 0.8 };
    await expect(analyzeBatteryBudget(factor)).rejects.toThrow('不能大于典型');
    const events = baseInput(); events.loads[0].schedule = { kind: 'event', durationSeconds: 2, eventsPerDay: 50_000 };
    await expect(analyzeBatteryBudget(events)).rejects.toThrow('不能超过 24 小时');
  });
});

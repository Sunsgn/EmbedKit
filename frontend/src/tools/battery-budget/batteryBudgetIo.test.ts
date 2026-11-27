import { describe, expect, it } from 'vitest';
import { analyzeBatteryBudget, type BatteryBudgetInput } from './batteryBudget';
import { BATTERY_LOAD_CSV_TEMPLATE, batteryBudgetJson, batteryBudgetLoadsCsv, batteryBudgetMarkdown, parseBatteryLoadsCsv } from './batteryBudgetIo';

const input = (): BatteryBudgetInput => ({ name: '=review', targetRuntimeDays: 30, pack: { cellCapacityAh: 1, cellNominalVoltageV: 3.7, cellLowSocVoltageV: 3.2, deviceMinimumVoltageV: 2.8, cellResistanceMaximumOhm: 0.2, seriesCells: 1, parallelCells: 1, monthlySelfDischargeFraction: 0, capacityFactors: [] }, rails: [], loads: [{ id: 'sleep', name: '=sleep', inputMode: 'battery-current', contributionMode: 'total-state', exclusiveGroupId: 'mode', schedule: { kind: 'continuous' }, currentTypicalA: 0.001, currentMaximumA: 0.002 }], peakScenarios: [{ id: 'peak', name: '峰值', loadIds: ['sleep'] }] });

describe('battery budget CSV and exports', () => {
  it('imports quoted real rows and isolates malformed rows', () => {
    const source = `${BATTERY_LOAD_CSV_TEMPLATE}\nsleep,"Sleep, base",battery-current,,total-state,mode,duty,0.9,,,0.00001,0.00002\nradio,TX,rail-current,rail,total-state,mode,event,,0.5,100,0.08,0.12\nbad,Bad,rail-current,,total-state,,event,,x,1,no,1\nsleep,Duplicate,battery-current,,incremental-load,,continuous,,,,0.1,0.2`;
    const result = parseBatteryLoadsCsv(source);
    expect(result.loads).toHaveLength(2); expect(result.loads[0]).toMatchObject({ id: 'sleep', name: 'Sleep, base', schedule: { kind: 'duty', fraction: 0.9 } });
    expect(result.diagnostics).toHaveLength(2); expect(result.diagnostics.map(item => item.line)).toEqual([4, 5]);
  });
  it('rejects missing headers, oversized input, and unclosed quotes', () => {
    expect(() => parseBatteryLoadsCsv('id,name\na,b')).toThrow('缺少必需列');
    expect(() => parseBatteryLoadsCsv('x'.repeat(256 * 1024 + 1))).toThrow('256 KiB');
    expect(parseBatteryLoadsCsv(`${BATTERY_LOAD_CSV_TEMPLATE}\na,"broken`).diagnostics[0]).toMatchObject({ code: 'battery.csv.invalid_quotes' });
  });
  it('exports auditable JSON, spreadsheet-safe CSV, and Markdown boundaries', async () => {
    const analysis = await analyzeBatteryBudget(input()), csv = batteryBudgetLoadsCsv(analysis), json = JSON.parse(batteryBudgetJson(analysis)), report = batteryBudgetMarkdown(analysis);
    expect(csv).toContain('"\'=sleep"'); expect(json).toMatchObject({ schemaVersion: 1, algorithmId: 'battery-energy-budget', inputDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(report).toContain('## 能力边界'); expect(report).toContain('battery-energy-budget v1.0.0');
  });
});

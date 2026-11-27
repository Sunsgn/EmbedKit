import { describe, expect, it } from "vitest";
import { analyzeI2cBudget, type I2cBudgetInput } from "./i2cBudget";

const input = (): I2cBudgetInput => ({
  name: "400 kHz 传感器总线",
  mode: "fast",
  busVoltageV: 3.3,
  configuredFrequencyHz: 400_000,
  controllerClockTolerancePercent: 0,
  busCapacitancePf: 100,
  capacitanceTolerancePercent: 10,
  pullupResistanceOhm: 2_200,
  pullupTolerancePercent: 1,
  totalLeakageMaximumA: 0.000002,
  requiredMarginPercent: 5,
  devices: [
    {
      id: "sensor",
      name: "传感器",
      lowLevelMaximumV: 0.4,
      sinkCurrentA: 0.003,
    },
  ],
  measured: {
    riseTimeNs: 220,
    lowTimeNs: 1_500,
    highTimeNs: 700,
    dataSetupTimeNs: 150,
  },
});

describe("I2C pull-up and timing budget", () => {
  it("calculates pull-up window, waveform margins, power, and a stable digest", async () => {
    const first = await analyzeI2cBudget(input()),
      second = await analyzeI2cBudget(input());
    expect(first.result.resistanceMinimumOhm).toBeCloseTo(966.666, 2);
    expect(first.result.resistanceMaximumOhm).toBeGreaterThan(3_000);
    expect(first.result.worstRiseTimeNs).toBeLessThan(300);
    expect(first.result.lowLevelCurrentMaximumA).toBeGreaterThan(0.001);
    expect(first.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "i2c.measured_riseTimeNs",
          status: "passed",
        }),
        expect.objectContaining({
          code: "i2c.pullup_sink_margin",
          status: "passed",
        }),
      ]),
    );
    expect(first.inputDigest).toBe(second.inputDigest);
  });
  it("distinguishes calculation from missing real waveform evidence", async () => {
    const value = input();
    delete value.measured;
    const result = await analyzeI2cBudget(value);
    expect(result.overallStatus).toBe("unknown");
    expect(result.findings).toContainEqual(
      expect.objectContaining({
        code: "i2c.waveform_evidence_missing",
        status: "unknown",
      }),
    );
  });
  it("fails when leakage prevents reaching a valid high level", async () => {
    const value = input();
    value.totalLeakageMaximumA = 0.0005;
    value.pullupResistanceOhm = 10_000;
    const result = await analyzeI2cBudget(value);
    expect(result.result.worstRiseTimeNs).toBeNull();
    expect(result.findings).toContainEqual(
      expect.objectContaining({
        code: "i2c.high_level_unreachable",
        status: "failed",
      }),
    );
  });
  it("supports stricter custom timing limits without platform assumptions", async () => {
    const value = input();
    value.mode = "custom";
    value.customLimits = {
      maximumFrequencyHz: 200_000,
      maximumRiseTimeNs: 150,
      minimumLowTimeNs: 2_000,
      minimumHighTimeNs: 1_000,
      minimumDataSetupTimeNs: 200,
    };
    const result = await analyzeI2cBudget(value);
    expect(result.overallStatus).toBe("failed");
    expect(result.findings).toContainEqual(
      expect.objectContaining({
        code: "i2c.frequency_margin",
        status: "failed",
      }),
    );
  });
  it("rejects invalid, duplicate, and over-limit device inputs", async () => {
    const negative = input();
    negative.busCapacitancePf = -1;
    await expect(analyzeI2cBudget(negative)).rejects.toThrow("总线电容必须是");
    const duplicate = input();
    duplicate.devices.push({ ...duplicate.devices[0] });
    await expect(analyzeI2cBudget(duplicate)).rejects.toThrow("重复 ID");
    const overLimit = input();
    overLimit.devices = Array.from({ length: 65 }, (_, index) => ({
      id: `device-${index}`,
      name: `器件 ${index}`,
      lowLevelMaximumV: 0.4,
      sinkCurrentA: 0.003,
    }));
    await expect(analyzeI2cBudget(overLimit)).rejects.toThrow("最多 64 个");
  });
});

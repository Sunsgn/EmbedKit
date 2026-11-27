import { describe, expect, it } from "vitest";
import { analyzeI2cBudget, type I2cBudgetInput } from "./i2cBudget";
import {
  i2cBudgetCsv,
  i2cBudgetJson,
  i2cBudgetMarkdown,
  importI2cBudgetInput,
  parseI2cDevicesCsv,
} from "./i2cBudgetIo";

const input = (): I2cBudgetInput => ({
  name: "=总线",
  mode: "fast",
  busVoltageV: 3.3,
  configuredFrequencyHz: 100_000,
  controllerClockTolerancePercent: 1,
  busCapacitancePf: 80,
  capacitanceTolerancePercent: 10,
  pullupResistanceOhm: 2_200,
  pullupTolerancePercent: 1,
  totalLeakageMaximumA: 0,
  requiredMarginPercent: 5,
  devices: [
    {
      id: "sensor",
      name: "+传感器",
      lowLevelMaximumV: 0.4,
      sinkCurrentA: 0.003,
    },
  ],
});

describe("I2C budget IO", () => {
  it("imports quoted device rows while isolating damaged and duplicate rows", () => {
    const parsed = parseI2cDevicesCsv(
      'id,name,vol_max_v,sink_current_a\r\nsensor,"温湿度, A",0.4,0.003\r\nsensor,重复,0.4,0.003\r\nbad,坏行,x,0.003',
    );
    expect(parsed.devices).toEqual([
      {
        id: "sensor",
        name: "温湿度, A",
        lowLevelMaximumV: 0.4,
        sinkCurrentA: 0.003,
      },
    ]);
    expect(parsed.diagnostics).toHaveLength(2);
    expect(parsed.diagnostics[0]).toMatchObject({
      line: 3,
      code: "i2c.csv.invalid_row",
    });
  });
  it("rejects missing columns and oversized sources", () => {
    expect(() => parseI2cDevicesCsv("id,name\na,b")).toThrow("缺少必需列");
    expect(() => parseI2cDevicesCsv("x".repeat(128 * 1024 + 1))).toThrow(
      "超过 128 KiB",
    );
  });
  it("imports standalone or evidence JSON and rejects unrelated data", () => {
    expect(importI2cBudgetInput(input())).toMatchObject({ mode: "fast" });
    expect(
      importI2cBudgetInput({ toolId: "i2c-budget", input: input() }),
    ).toMatchObject({ devices: [{ id: "sensor" }] });
    expect(() => importI2cBudgetInput({ toolId: "other" })).toThrow(
      "不包含兼容",
    );
  });
  it("exports bounded auditable JSON, CSV, and Markdown", async () => {
    const analysis = await analyzeI2cBudget(input()),
      json = i2cBudgetJson(analysis),
      csv = i2cBudgetCsv(analysis),
      markdown = i2cBudgetMarkdown(analysis);
    expect(json).toContain('"inputDigest"');
    expect(csv).toContain("i2c.frequency_margin");
    expect(csv).not.toContain('"=总线"');
    expect(markdown).toContain("能力边界");
    expect(markdown).toContain(analysis.inputDigest);
  });
});

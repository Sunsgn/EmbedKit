import { describe, expect, it } from "vitest";
import {
  analyzeInterruptBudget,
  type InterruptBudgetInput,
} from "./interruptBudget";
const input = (): InterruptBudgetInput => ({
  name: "控制中断",
  priorityDirection: "lower-number-higher",
  entryExitOverheadUs: 1,
  globalMaximumDisabledUs: 3,
  requiredCpuHeadroomPercent: 10,
  stackBudgetBytes: 2048,
  baseStackBytes: 256,
  sources: [
    {
      id: "control",
      name: "控制环",
      priority: 1,
      typicalRateHz: 1000,
      maximumRateHz: 1000,
      typicalExecutionUs: 20,
      maximumExecutionUs: 30,
      maximumCriticalSectionUs: 0,
      stackFrameBytes: 256,
      deadlineUs: 500,
    },
    {
      id: "uart",
      name: "UART",
      priority: 3,
      typicalRateHz: 100,
      maximumRateHz: 500,
      typicalExecutionUs: 10,
      maximumExecutionUs: 20,
      maximumCriticalSectionUs: 2,
      stackFrameBytes: 128,
      deadlineUs: 1000,
    },
  ],
});
describe("interrupt load and response budget", () => {
  it("calculates CPU, blocking, fixed-priority response, stack, and stable evidence", async () => {
    const first = await analyzeInterruptBudget(input()),
      second = await analyzeInterruptBudget(input());
    expect(first.result.maximumCpuUtilization).toBeCloseTo(0.0415);
    expect(first.result.response[1].higherPriorityIds).toEqual(["control"]);
    expect(first.result.response[1].responseTimeUs).toBe(55);
    expect(first.result.maximumNestedStackBytes).toBe(640);
    expect(first.overallStatus).toBe("passed");
    expect(first.inputDigest).toBe(second.inputDigest);
  });
  it("fails overloaded or deadline-missing configurations explicitly", async () => {
    const overloaded = input();
    overloaded.sources[0].maximumExecutionUs = 900;
    overloaded.sources[0].deadlineUs = 500;
    expect((await analyzeInterruptBudget(overloaded)).overallStatus).toBe(
      "failed",
    );
    const unknown = input();
    delete unknown.sources[0].deadlineUs;
    expect((await analyzeInterruptBudget(unknown)).findings).toContainEqual(
      expect.objectContaining({
        code: "interrupt.deadline_missing",
        status: "unknown",
      }),
    );
  });
  it("supports reversed priority numbering without platform assumptions", async () => {
    const value = input();
    value.priorityDirection = "higher-number-higher";
    const result = await analyzeInterruptBudget(value);
    expect(
      result.result.response.find((item) => item.id === "control")
        ?.higherPriorityIds,
    ).toEqual(["uart"]);
  });
  it("rejects duplicate IDs, inconsistent maxima, and source overflow", async () => {
    const duplicate = input();
    duplicate.sources.push({ ...duplicate.sources[0] });
    await expect(analyzeInterruptBudget(duplicate)).rejects.toThrow("重复 ID");
    const invalid = input();
    invalid.sources[0].maximumRateHz = 1;
    await expect(analyzeInterruptBudget(invalid)).rejects.toThrow(
      "不能低于典型频率",
    );
    const over = input();
    over.sources = Array.from({ length: 129 }, (_, index) => ({
      ...over.sources[0],
      id: `irq-${index}`,
    }));
    await expect(analyzeInterruptBudget(over)).rejects.toThrow("最多 128 个");
  });
});

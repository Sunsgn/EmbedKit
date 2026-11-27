import { describe, expect, it } from "vitest";
import { analyzeDmaBudget, type DmaBudgetInput } from "./dmaBudget";

const input = (): DmaBudgetInput => ({
  name: "UART RX DMA",
  ringCapacityBytes: 4096,
  alignmentBytes: 32,
  dmaSustainedBytesPerSecond: 10_000_000,
  dmaDescriptorSetupMicroseconds: 2,
  consumerTypicalBytesPerSecond: 400_000,
  consumerMinimumBytesPerSecond: 250_000,
  requiredMarginPercent: 10,
  sources: [
    {
      id: "uart",
      name: "UART RX",
      payloadBytesPerSample: 64,
      framingBytesPerSample: 0,
      samplesPerSecond: 2_000,
      maximumAdditionalBurstSamples: 8,
      dmaBlockBytes: 256,
    },
  ],
  peakScenarios: [
    {
      id: "flash",
      name: "Flash 擦除阻塞",
      sourceIds: ["uart"],
      serviceBlackoutMs: 20,
    },
  ],
});

describe("DMA and ring buffer budget", () => {
  it("calculates bandwidth, descriptor overhead, burst capacity, and stable evidence", async () => {
    const first = await analyzeDmaBudget(input()),
      second = await analyzeDmaBudget(input());
    expect(first.result.averageIngressBytesPerSecond).toBe(128_000);
    expect(first.result.descriptorsPerSecond).toBe(500);
    expect(first.result.scenarios[0]).toMatchObject({
      blackoutIngressBytes: 2_560,
      additionalBurstBytes: 512,
      requiredBytes: 3_072,
      status: "passed",
    });
    expect(first.overallStatus).toBe("passed");
    expect(first.inputDigest).toBe(second.inputDigest);
  });
  it("reports deterministic overflow time when consumer cannot keep up", async () => {
    const value = input();
    value.consumerMinimumBytesPerSecond = 64_000;
    const result = await analyzeDmaBudget(value);
    expect(result.result.secondsToOverflowFromEmpty).toBeCloseTo(0.064);
    expect(result.findings).toContainEqual(
      expect.objectContaining({
        code: "dma.consumer_margin",
        status: "failed",
      }),
    );
  });
  it("fails an undersized ring and exposes byte deficit evidence", async () => {
    const value = input();
    value.ringCapacityBytes = 1024;
    const result = await analyzeDmaBudget(value);
    expect(result.result.scenarios[0]).toMatchObject({
      marginBytes: -2048,
      status: "failed",
    });
    expect(result.findings).toContainEqual(
      expect.objectContaining({
        code: "dma.ring_capacity_margin",
        status: "failed",
      }),
    );
  });
  it("marks missing peak evidence and unknown scenario sources", async () => {
    const missing = input();
    missing.peakScenarios = [];
    expect((await analyzeDmaBudget(missing)).overallStatus).toBe("unknown");
    const unknown = input();
    unknown.peakScenarios[0].sourceIds = ["removed"];
    const result = await analyzeDmaBudget(unknown);
    expect(result.findings).toContainEqual(
      expect.objectContaining({
        code: "dma.scenario_source_missing",
        status: "unknown",
      }),
    );
  });
  it("rejects duplicate IDs, invalid blocks, and resource-limit violations", async () => {
    const duplicate = input();
    duplicate.sources.push({ ...duplicate.sources[0] });
    await expect(analyzeDmaBudget(duplicate)).rejects.toThrow("重复 ID");
    const invalid = input();
    invalid.sources[0].dmaBlockBytes = 0;
    await expect(analyzeDmaBudget(invalid)).rejects.toThrow("DMA 块必须是");
    const over = input();
    over.sources = Array.from({ length: 129 }, (_, index) => ({
      ...over.sources[0],
      id: `source-${index}`,
    }));
    await expect(analyzeDmaBudget(over)).rejects.toThrow("最多 128 个");
  });
});

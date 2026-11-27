import { describe, expect, it } from "vitest";
import { analyzeDmaBudget, type DmaBudgetInput } from "./dmaBudget";
import {
  dmaBudgetCsv,
  dmaBudgetJson,
  dmaBudgetMarkdown,
  importDmaBudgetInput,
  parseDmaSourcesCsv,
} from "./dmaBudgetIo";
const input = (): DmaBudgetInput => ({
  name: "DMA",
  ringCapacityBytes: 4096,
  alignmentBytes: 32,
  dmaSustainedBytesPerSecond: 1_000_000,
  dmaDescriptorSetupMicroseconds: 2,
  consumerTypicalBytesPerSecond: 200_000,
  consumerMinimumBytesPerSecond: 150_000,
  requiredMarginPercent: 10,
  sources: [
    {
      id: "uart",
      name: "=UART",
      payloadBytesPerSample: 64,
      framingBytesPerSample: 0,
      samplesPerSecond: 1000,
      maximumAdditionalBurstSamples: 4,
      dmaBlockBytes: 256,
    },
  ],
  peakScenarios: [
    { id: "block", name: "阻塞", sourceIds: ["uart"], serviceBlackoutMs: 20 },
  ],
});
describe("DMA budget IO", () => {
  it("imports valid rows and isolates malformed or duplicate rows", () => {
    const result = parseDmaSourcesCsv(
      'id,name,payload_bytes,framing_bytes,samples_per_second,additional_burst_samples,dma_block_bytes\na,"UART, A",64,0,1000,4,256\na,重复,64,0,1,0,64\nb,坏行,x,0,1,0,64',
    );
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0].name).toBe("UART, A");
    expect(result.diagnostics).toHaveLength(2);
  });
  it("rejects missing columns and oversized files", () => {
    expect(() => parseDmaSourcesCsv("id,name\na,b")).toThrow("缺少必需列");
    expect(() => parseDmaSourcesCsv("x".repeat(256 * 1024 + 1))).toThrow(
      "超过 256 KiB",
    );
  });
  it("imports standalone/evidence JSON and exports auditable formats", async () => {
    expect(
      importDmaBudgetInput({ toolId: "dma-budget", input: input() }),
    ).toMatchObject({ ringCapacityBytes: 4096 });
    expect(() => importDmaBudgetInput({ toolId: "other" })).toThrow(
      "不包含兼容",
    );
    const analysis = await analyzeDmaBudget(input());
    expect(dmaBudgetJson(analysis)).toContain('"inputDigest"');
    expect(dmaBudgetCsv(analysis)).toContain("'=UART");
    expect(dmaBudgetMarkdown(analysis)).toContain("能力边界");
  });
});

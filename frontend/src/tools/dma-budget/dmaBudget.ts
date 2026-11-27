export const DMA_BUDGET_SCHEMA_VERSION = 1;
export const DMA_BUDGET_ALGORITHM = {
  id: "dma-ring-bandwidth-budget",
  version: "1.0.0",
} as const;
export const DMA_MAX_SOURCES = 128,
  DMA_MAX_SCENARIOS = 64;

export interface DmaSourceInput {
  id: string;
  name: string;
  payloadBytesPerSample: number;
  framingBytesPerSample: number;
  samplesPerSecond: number;
  maximumAdditionalBurstSamples: number;
  dmaBlockBytes: number;
}
export interface DmaPeakScenarioInput {
  id: string;
  name: string;
  sourceIds: string[];
  serviceBlackoutMs: number;
}
export interface DmaBudgetInput {
  name: string;
  ringCapacityBytes: number;
  alignmentBytes: number;
  dmaSustainedBytesPerSecond: number;
  dmaDescriptorSetupMicroseconds: number;
  consumerTypicalBytesPerSecond: number;
  consumerMinimumBytesPerSecond: number;
  requiredMarginPercent: number;
  sources: DmaSourceInput[];
  peakScenarios: DmaPeakScenarioInput[];
}
export type DmaStatus = "passed" | "marginal" | "failed" | "unknown";
export interface DmaFinding {
  status: DmaStatus;
  code: string;
  title: string;
  basis: string;
  confidence: "high" | "medium";
}

const finite = (
  value: number,
  label: string,
  minimum = 0,
  maximum = Number.MAX_VALUE,
) => {
  if (!Number.isFinite(value) || value < minimum || value > maximum)
    throw new Error(`${label}必须是 ${minimum} 到 ${maximum} 范围内的有限数`);
  return value;
};
const integer = (
  value: number,
  label: string,
  minimum: number,
  maximum: number,
) => {
  if (!Number.isInteger(value) || value < minimum || value > maximum)
    throw new Error(`${label}必须是 ${minimum} 到 ${maximum} 范围内的整数`);
  return value;
};
function unique<T extends { id: string }>(items: T[], label: string) {
  const ids = new Set<string>();
  for (const item of items) {
    if (!item.id.trim()) throw new Error(`${label}存在空 ID`);
    if (ids.has(item.id)) throw new Error(`${label}存在重复 ID：${item.id}`);
    ids.add(item.id);
  }
}
const align = (value: number, alignment: number) =>
  Math.ceil(value / alignment) * alignment;
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, stable(item)]),
    );
  return value;
}
export async function dmaInputDigest(input: DmaBudgetInput) {
  const encoded = new TextEncoder().encode(JSON.stringify(stable(input))),
    digest = await crypto.subtle.digest("SHA-256", encoded);
  return [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}
function statusForMargin(marginPercent: number, required: number): DmaStatus {
  return marginPercent < 0
    ? "failed"
    : marginPercent < required
      ? "marginal"
      : "passed";
}

export async function analyzeDmaBudget(input: DmaBudgetInput) {
  if (input.sources.length > DMA_MAX_SOURCES)
    throw new Error(`数据源最多 ${DMA_MAX_SOURCES} 个`);
  if (input.peakScenarios.length > DMA_MAX_SCENARIOS)
    throw new Error(`峰值场景最多 ${DMA_MAX_SCENARIOS} 个`);
  unique(input.sources, "数据源");
  unique(input.peakScenarios, "峰值场景");
  integer(input.ringCapacityBytes, "环形缓冲区容量", 1, 1024 ** 3);
  integer(input.alignmentBytes, "对齐字节", 1, 1024 ** 2);
  finite(
    input.dmaSustainedBytesPerSecond,
    "DMA 持续带宽",
    Number.MIN_VALUE,
    1e15,
  );
  finite(input.dmaDescriptorSetupMicroseconds, "DMA 描述符开销", 0, 1e9);
  finite(input.consumerTypicalBytesPerSecond, "消费者典型速度", 0, 1e15);
  finite(input.consumerMinimumBytesPerSecond, "消费者最低速度", 0, 1e15);
  if (input.consumerMinimumBytesPerSecond > input.consumerTypicalBytesPerSecond)
    throw new Error("消费者最低速度不能高于典型速度");
  finite(input.requiredMarginPercent, "要求裕量", 0, 100);
  const sourceResults = input.sources.map((source) => {
    integer(
      source.payloadBytesPerSample,
      `${source.name}每样本负载`,
      1,
      1024 ** 2,
    );
    integer(
      source.framingBytesPerSample,
      `${source.name}每样本开销`,
      0,
      1024 ** 2,
    );
    finite(source.samplesPerSecond, `${source.name}采样率`, 0, 1e9);
    integer(
      source.maximumAdditionalBurstSamples,
      `${source.name}额外突发样本`,
      0,
      1e9,
    );
    integer(source.dmaBlockBytes, `${source.name} DMA 块`, 1, 1024 ** 3);
    const bytesPerSample =
        source.payloadBytesPerSample + source.framingBytesPerSample,
      averageBytesPerSecond = bytesPerSample * source.samplesPerSecond,
      additionalBurstBytes =
        bytesPerSample * source.maximumAdditionalBurstSamples,
      descriptorsPerSecond = averageBytesPerSecond / source.dmaBlockBytes;
    return {
      ...source,
      bytesPerSample,
      averageBytesPerSecond,
      additionalBurstBytes,
      descriptorsPerSecond,
    };
  });
  const averageIngressBytesPerSecond = sourceResults.reduce(
      (sum, item) => sum + item.averageBytesPerSecond,
      0,
    ),
    descriptorsPerSecond = sourceResults.reduce(
      (sum, item) => sum + item.descriptorsPerSecond,
      0,
    ),
    dmaTransferUtilization =
      averageIngressBytesPerSecond / input.dmaSustainedBytesPerSecond,
    dmaSetupUtilization =
      (descriptorsPerSecond * input.dmaDescriptorSetupMicroseconds) / 1e6,
    dmaTotalUtilization = dmaTransferUtilization + dmaSetupUtilization;
  const dmaMarginPercent = (1 - dmaTotalUtilization) * 100,
    consumerMarginPercent =
      averageIngressBytesPerSecond === 0
        ? 100
        : ((input.consumerMinimumBytesPerSecond -
            averageIngressBytesPerSecond) /
            averageIngressBytesPerSecond) *
          100;
  const byId = new Map(sourceResults.map((item) => [item.id, item]));
  const scenarios = input.peakScenarios.map((scenario) => {
    if (!scenario.sourceIds.length)
      throw new Error(`峰值场景 ${scenario.name} 至少需要一个数据源`);
    if (new Set(scenario.sourceIds).size !== scenario.sourceIds.length)
      throw new Error(`峰值场景 ${scenario.name} 存在重复数据源`);
    finite(
      scenario.serviceBlackoutMs,
      `${scenario.name}服务中断`,
      0,
      86_400_000,
    );
    const unknownSourceIds = scenario.sourceIds.filter((id) => !byId.has(id)),
      selected = scenario.sourceIds.flatMap((id) => byId.get(id) ?? []),
      blackoutIngressBytes = selected.reduce(
        (sum, item) =>
          sum +
          (item.averageBytesPerSecond * scenario.serviceBlackoutMs) / 1000,
        0,
      ),
      additionalBurstBytes = selected.reduce(
        (sum, item) => sum + item.additionalBurstBytes,
        0,
      ),
      requiredBytes = align(
        blackoutIngressBytes + additionalBurstBytes,
        input.alignmentBytes,
      ),
      marginBytes = input.ringCapacityBytes - requiredBytes,
      marginPercent =
        requiredBytes === 0 ? 100 : (marginBytes / requiredBytes) * 100,
      status: DmaStatus = unknownSourceIds.length
        ? "unknown"
        : statusForMargin(marginPercent, input.requiredMarginPercent);
    return {
      id: scenario.id,
      name: scenario.name,
      serviceBlackoutMs: scenario.serviceBlackoutMs,
      sourceIds: scenario.sourceIds,
      unknownSourceIds,
      blackoutIngressBytes,
      additionalBurstBytes,
      requiredBytes,
      marginBytes,
      marginPercent,
      status,
    };
  });
  const netDeficitBytesPerSecond = Math.max(
      0,
      averageIngressBytesPerSecond - input.consumerMinimumBytesPerSecond,
    ),
    secondsToOverflowFromEmpty =
      netDeficitBytesPerSecond > 0
        ? input.ringCapacityBytes / netDeficitBytesPerSecond
        : null;
  const findings: DmaFinding[] = [
    {
      status: statusForMargin(dmaMarginPercent, input.requiredMarginPercent),
      code: "dma.bandwidth_margin",
      title: "DMA 带宽与描述符开销裕量",
      basis: `传输利用率 ${(dmaTransferUtilization * 100).toFixed(3)}%，描述符开销 ${(dmaSetupUtilization * 100).toFixed(3)}%，剩余裕量 ${dmaMarginPercent.toFixed(3)}%。`,
      confidence: "medium",
    },
    {
      status: statusForMargin(
        consumerMarginPercent,
        input.requiredMarginPercent,
      ),
      code: "dma.consumer_margin",
      title: "持续消费带宽裕量",
      basis: `平均输入 ${averageIngressBytesPerSecond.toFixed(3)} B/s，最低消费 ${input.consumerMinimumBytesPerSecond.toFixed(3)} B/s，裕量 ${consumerMarginPercent.toFixed(3)}%。${secondsToOverflowFromEmpty === null ? "" : ` 若持续拥塞，空缓冲区约 ${secondsToOverflowFromEmpty.toFixed(6)} 秒溢出。`}`,
      confidence: "high",
    },
  ];
  if (!input.peakScenarios.length)
    findings.push({
      status: "unknown",
      code: "dma.peak_scenario_missing",
      title: "未验证服务中断与并发突发",
      basis: "没有配置峰值场景，无法核算环形缓冲区容量。",
      confidence: "high",
    });
  for (const scenario of scenarios)
    findings.push(
      scenario.unknownSourceIds.length
        ? {
            status: "unknown",
            code: "dma.scenario_source_missing",
            title: `${scenario.name}引用未知数据源`,
            basis: `未知 ID：${scenario.unknownSourceIds.join("、")}。`,
            confidence: "high",
          }
        : {
            status: scenario.status,
            code: "dma.ring_capacity_margin",
            title: `${scenario.name}缓冲区容量裕量`,
            basis: `需要 ${scenario.requiredBytes} B，现有 ${input.ringCapacityBytes} B，差额 ${scenario.marginBytes} B，裕量 ${scenario.marginPercent.toFixed(3)}%。`,
            confidence: "high",
          },
    );
  const overallStatus: DmaStatus = findings.some(
    (item) => item.status === "failed",
  )
    ? "failed"
    : findings.some((item) => item.status === "unknown")
      ? "unknown"
      : findings.some((item) => item.status === "marginal")
        ? "marginal"
        : "passed";
  return {
    schemaVersion: DMA_BUDGET_SCHEMA_VERSION,
    toolId: "dma-budget",
    toolVersion: "1.0.0",
    algorithmId: DMA_BUDGET_ALGORITHM.id,
    algorithmVersion: DMA_BUDGET_ALGORITHM.version,
    calculatedAt: new Date().toISOString(),
    inputDigest: await dmaInputDigest(input),
    input,
    result: {
      averageIngressBytesPerSecond,
      descriptorsPerSecond,
      dmaTransferUtilization,
      dmaSetupUtilization,
      dmaTotalUtilization,
      dmaMarginPercent,
      consumerMarginPercent,
      netDeficitBytesPerSecond,
      secondsToOverflowFromEmpty,
      sources: sourceResults,
      scenarios,
    },
    findings,
    overallStatus,
    unknowns: findings
      .filter((item) => item.status === "unknown")
      .map((item) => item.basis),
    assumptions: [
      "额外突发样本按服务中断开始时同时进入缓冲区计算，不从平均流量中扣除。",
      "DMA 描述符频率按平均字节率除以每块字节数估算。",
    ],
    boundaries: [
      "未建模总线仲裁、Cache 一致性、内存总线竞争和具体 DMA 控制器描述符限制。",
      "消费者最低速度必须来自实际任务调度、存储写入或协议栈压测证据。",
    ],
  };
}

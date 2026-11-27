export const INTERRUPT_BUDGET_SCHEMA_VERSION = 1;
export const INTERRUPT_BUDGET_ALGORITHM = {
  id: "fixed-priority-interrupt-rta",
  version: "1.0.0",
} as const;
export const INTERRUPT_MAX_SOURCES = 128,
  INTERRUPT_RTA_MAX_ITERATIONS = 1000;
export interface InterruptSourceInput {
  id: string;
  name: string;
  priority: number;
  typicalRateHz: number;
  maximumRateHz: number;
  typicalExecutionUs: number;
  maximumExecutionUs: number;
  maximumCriticalSectionUs: number;
  stackFrameBytes: number;
  deadlineUs?: number;
}
export interface InterruptBudgetInput {
  name: string;
  priorityDirection: "lower-number-higher" | "higher-number-higher";
  entryExitOverheadUs: number;
  globalMaximumDisabledUs: number;
  requiredCpuHeadroomPercent: number;
  stackBudgetBytes: number;
  baseStackBytes: number;
  sources: InterruptSourceInput[];
}
export type InterruptStatus = "passed" | "marginal" | "failed" | "unknown";
export interface InterruptFinding {
  status: InterruptStatus;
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
export async function interruptInputDigest(input: InterruptBudgetInput) {
  const encoded = new TextEncoder().encode(JSON.stringify(stable(input))),
    digest = await crypto.subtle.digest("SHA-256", encoded);
  return [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}
const marginStatus = (percent: number, required: number): InterruptStatus =>
  percent < 0 ? "failed" : percent < required ? "marginal" : "passed";

export async function analyzeInterruptBudget(input: InterruptBudgetInput) {
  if (input.sources.length > INTERRUPT_MAX_SOURCES)
    throw new Error(`中断源最多 ${INTERRUPT_MAX_SOURCES} 个`);
  finite(input.entryExitOverheadUs, "中断进出开销", 0, 1e9);
  finite(input.globalMaximumDisabledUs, "全局最长关中断", 0, 1e9);
  finite(input.requiredCpuHeadroomPercent, "CPU 要求余量", 0, 100);
  integer(input.stackBudgetBytes, "中断栈预算", 1, 1024 ** 3);
  integer(input.baseStackBytes, "基础栈占用", 0, 1024 ** 3);
  const ids = new Set<string>();
  for (const source of input.sources) {
    if (!source.id.trim()) throw new Error("中断源存在空 ID");
    if (ids.has(source.id)) throw new Error(`中断源存在重复 ID：${source.id}`);
    ids.add(source.id);
    integer(source.priority, `${source.name}优先级`, -1_000_000, 1_000_000);
    finite(source.typicalRateHz, `${source.name}典型频率`, 0, 1e9);
    finite(source.maximumRateHz, `${source.name}最大频率`, 0, 1e9);
    if (source.maximumRateHz < source.typicalRateHz)
      throw new Error(`${source.name}最大频率不能低于典型频率`);
    finite(source.typicalExecutionUs, `${source.name}典型执行时间`, 0, 1e9);
    finite(source.maximumExecutionUs, `${source.name}最大执行时间`, 0, 1e9);
    if (source.maximumExecutionUs < source.typicalExecutionUs)
      throw new Error(`${source.name}最大执行时间不能低于典型值`);
    finite(
      source.maximumCriticalSectionUs,
      `${source.name}临界区`,
      0,
      source.maximumExecutionUs,
    );
    integer(source.stackFrameBytes, `${source.name}栈帧`, 0, 1024 ** 3);
    if (source.deadlineUs !== undefined)
      finite(
        source.deadlineUs,
        `${source.name}截止时间`,
        Number.MIN_VALUE,
        1e12,
      );
  }
  const isHigher = (left: InterruptSourceInput, right: InterruptSourceInput) =>
    input.priorityDirection === "lower-number-higher"
      ? left.priority < right.priority
      : left.priority > right.priority;
  const execution = (source: InterruptSourceInput, maximum: boolean) =>
    (maximum ? source.maximumExecutionUs : source.typicalExecutionUs) +
    input.entryExitOverheadUs;
  const typicalCpuUtilization = input.sources.reduce(
      (sum, source) =>
        sum + (source.typicalRateHz * execution(source, false)) / 1e6,
      0,
    ),
    maximumCpuUtilization = input.sources.reduce(
      (sum, source) =>
        sum + (source.maximumRateHz * execution(source, true)) / 1e6,
      0,
    ),
    cpuHeadroomPercent = (1 - maximumCpuUtilization) * 100;
  const response = input.sources.map((source) => {
    const higher = input.sources.filter(
        (item) => isHigher(item, source) && item.maximumRateHz > 0,
      ),
      lowerBlocking = input.sources
        .filter((item) => isHigher(source, item))
        .reduce(
          (maximum, item) => Math.max(maximum, item.maximumCriticalSectionUs),
          0,
        ),
      blockingUs = Math.max(input.globalMaximumDisabledUs, lowerBlocking),
      ownExecutionUs = execution(source, true);
    let responseTimeUs = ownExecutionUs + blockingUs,
      converged = false,
      iterations = 0;
    for (; iterations < INTERRUPT_RTA_MAX_ITERATIONS; iterations += 1) {
      const interference = higher.reduce(
          (sum, item) =>
            sum +
            Math.ceil((responseTimeUs * item.maximumRateHz) / 1e6) *
              execution(item, true),
          0,
        ),
        next = ownExecutionUs + blockingUs + interference;
      if (Math.abs(next - responseTimeUs) < 1e-9) {
        responseTimeUs = next;
        converged = true;
        break;
      }
      responseTimeUs = next;
      if (
        !Number.isFinite(responseTimeUs) ||
        responseTimeUs > 1e12 ||
        (source.deadlineUs !== undefined &&
          responseTimeUs > source.deadlineUs * 1000)
      )
        break;
    }
    const marginPercent =
        source.deadlineUs === undefined
          ? null
          : ((source.deadlineUs - responseTimeUs) / source.deadlineUs) * 100,
      status: InterruptStatus = !converged
        ? "failed"
        : marginPercent === null
          ? "unknown"
          : marginStatus(marginPercent, input.requiredCpuHeadroomPercent);
    return {
      id: source.id,
      name: source.name,
      priority: source.priority,
      ownExecutionUs,
      blockingUs,
      higherPriorityIds: higher.map((item) => item.id),
      responseTimeUs,
      deadlineUs: source.deadlineUs ?? null,
      marginPercent,
      converged,
      iterations: iterations + 1,
      status,
    };
  });
  const ordered = [...input.sources].sort((a, b) =>
      input.priorityDirection === "lower-number-higher"
        ? b.priority - a.priority
        : a.priority - b.priority,
    ),
    maximumNestedStackBytes =
      input.baseStackBytes +
      ordered.reduce((sum, item) => sum + item.stackFrameBytes, 0),
    stackMarginBytes = input.stackBudgetBytes - maximumNestedStackBytes,
    stackMarginPercent =
      maximumNestedStackBytes === 0
        ? 100
        : (stackMarginBytes / maximumNestedStackBytes) * 100;
  const findings: InterruptFinding[] = [
    {
      status: marginStatus(
        cpuHeadroomPercent,
        input.requiredCpuHeadroomPercent,
      ),
      code: "interrupt.cpu_headroom",
      title: "最坏中断 CPU 余量",
      basis: `典型占用 ${(typicalCpuUtilization * 100).toFixed(3)}%，最坏占用 ${(maximumCpuUtilization * 100).toFixed(3)}%，余量 ${cpuHeadroomPercent.toFixed(3)}%。`,
      confidence: "medium",
    },
    {
      status: marginStatus(
        stackMarginPercent,
        input.requiredCpuHeadroomPercent,
      ),
      code: "interrupt.stack_margin",
      title: "保守嵌套栈余量",
      basis: `保守嵌套需要 ${maximumNestedStackBytes} B，预算 ${input.stackBudgetBytes} B，差额 ${stackMarginBytes} B。`,
      confidence: "medium",
    },
  ];
  for (const item of response)
    findings.push(
      item.status === "unknown"
        ? {
            status: "unknown",
            code: "interrupt.deadline_missing",
            title: `${item.name}缺少截止时间`,
            basis: `已计算最坏响应 ${item.responseTimeUs.toFixed(3)} μs，但没有验收截止时间。`,
            confidence: "medium",
          }
        : {
            status: item.status,
            code: item.converged
              ? "interrupt.response_margin"
              : "interrupt.response_nonconvergent",
            title: `${item.name}响应时间裕量`,
            basis: item.converged
              ? `最坏响应 ${item.responseTimeUs.toFixed(3)} μs，截止 ${item.deadlineUs} μs，裕量 ${item.marginPercent?.toFixed(3)}%。`
              : "固定优先级响应时间迭代未收敛，系统可能不可调度。",
            confidence: "medium",
          },
    );
  const overallStatus: InterruptStatus = findings.some(
    (item) => item.status === "failed",
  )
    ? "failed"
    : findings.some((item) => item.status === "unknown")
      ? "unknown"
      : findings.some((item) => item.status === "marginal")
        ? "marginal"
        : "passed";
  return {
    schemaVersion: INTERRUPT_BUDGET_SCHEMA_VERSION,
    toolId: "interrupt-budget",
    toolVersion: "1.0.0",
    algorithmId: INTERRUPT_BUDGET_ALGORITHM.id,
    algorithmVersion: INTERRUPT_BUDGET_ALGORITHM.version,
    calculatedAt: new Date().toISOString(),
    inputDigest: await interruptInputDigest(input),
    input,
    result: {
      typicalCpuUtilization,
      maximumCpuUtilization,
      cpuHeadroomPercent,
      maximumNestedStackBytes,
      stackMarginBytes,
      stackMarginPercent,
      response,
    },
    findings,
    overallStatus,
    unknowns: findings
      .filter((item) => item.status === "unknown")
      .map((item) => item.basis),
    assumptions: [
      "响应时间使用固定优先级抢占模型；同优先级中断不互相抢占。",
      "最低优先级到最高优先级的所有栈帧相加作为保守嵌套栈上界。",
    ],
    boundaries: [
      "未建模特定内核的尾链、延迟到达优化、Cache miss、总线竞争和 FPU 延迟保存。",
      "执行时间、频率、关中断时间和栈帧必须来自构建产物、测量或芯片/内核文档；估计值不视为实测证据。",
    ],
  };
}

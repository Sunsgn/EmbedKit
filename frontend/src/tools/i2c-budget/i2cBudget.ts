export const I2C_BUDGET_SCHEMA_VERSION = 1;
export const I2C_BUDGET_ALGORITHM = {
  id: "i2c-pullup-timing-budget",
  version: "1.0.0",
} as const;
export const I2C_MAX_DEVICES = 64;

export type I2cModeId = "standard" | "fast" | "fast-plus" | "custom";
export interface I2cTimingLimits {
  maximumFrequencyHz: number;
  maximumRiseTimeNs: number;
  minimumLowTimeNs: number;
  minimumHighTimeNs: number;
  minimumDataSetupTimeNs: number;
}
export const I2C_MODE_SPECS: Readonly<
  Record<Exclude<I2cModeId, "custom">, I2cTimingLimits>
> = {
  standard: {
    maximumFrequencyHz: 100_000,
    maximumRiseTimeNs: 1_000,
    minimumLowTimeNs: 4_700,
    minimumHighTimeNs: 4_000,
    minimumDataSetupTimeNs: 250,
  },
  fast: {
    maximumFrequencyHz: 400_000,
    maximumRiseTimeNs: 300,
    minimumLowTimeNs: 1_300,
    minimumHighTimeNs: 600,
    minimumDataSetupTimeNs: 100,
  },
  "fast-plus": {
    maximumFrequencyHz: 1_000_000,
    maximumRiseTimeNs: 120,
    minimumLowTimeNs: 500,
    minimumHighTimeNs: 260,
    minimumDataSetupTimeNs: 50,
  },
};
export interface I2cSinkDevice {
  id: string;
  name: string;
  lowLevelMaximumV: number;
  sinkCurrentA: number;
}
export interface I2cMeasuredTiming {
  riseTimeNs?: number;
  lowTimeNs?: number;
  highTimeNs?: number;
  dataSetupTimeNs?: number;
}
export interface I2cBudgetInput {
  name: string;
  mode: I2cModeId;
  customLimits?: I2cTimingLimits;
  busVoltageV: number;
  configuredFrequencyHz: number;
  controllerClockTolerancePercent: number;
  busCapacitancePf: number;
  capacitanceTolerancePercent: number;
  pullupResistanceOhm: number;
  pullupTolerancePercent: number;
  totalLeakageMaximumA: number;
  requiredMarginPercent: number;
  devices: I2cSinkDevice[];
  measured?: I2cMeasuredTiming;
}
export type I2cEngineeringStatus = "passed" | "marginal" | "failed" | "unknown";
export interface I2cFinding {
  status: I2cEngineeringStatus;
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
function uniqueDevices(devices: I2cSinkDevice[]) {
  const ids = new Set<string>();
  for (const device of devices) {
    if (!device.id.trim()) throw new Error("器件存在空 ID");
    if (ids.has(device.id)) throw new Error(`器件存在重复 ID：${device.id}`);
    ids.add(device.id);
  }
}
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
export async function i2cInputDigest(input: I2cBudgetInput) {
  const encoded = new TextEncoder().encode(JSON.stringify(stable(input))),
    digest = await crypto.subtle.digest("SHA-256", encoded);
  return [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}
export function resolveI2cTimingLimits(input: I2cBudgetInput) {
  const limits =
    input.mode === "custom" ? input.customLimits : I2C_MODE_SPECS[input.mode];
  if (!limits) throw new Error("自定义模式必须提供时序限制");
  finite(
    limits.maximumFrequencyHz,
    "模式最高频率",
    Number.MIN_VALUE,
    10_000_000,
  );
  finite(limits.maximumRiseTimeNs, "最大上升时间", Number.MIN_VALUE, 1_000_000);
  finite(limits.minimumLowTimeNs, "最小低电平时间", 0, 1_000_000);
  finite(limits.minimumHighTimeNs, "最小高电平时间", 0, 1_000_000);
  finite(limits.minimumDataSetupTimeNs, "最小数据建立时间", 0, 1_000_000);
  return limits;
}
function riseTime(
  resistanceOhm: number,
  capacitancePf: number,
  voltageV: number,
  leakageA: number,
) {
  const finalVoltageV = voltageV - leakageA * resistanceOhm;
  if (finalVoltageV <= 0.7 * voltageV)
    return { nanoseconds: null, finalVoltageV };
  const seconds =
    resistanceOhm *
    capacitancePf *
    1e-12 *
    Math.log(
      (finalVoltageV - 0.3 * voltageV) / (finalVoltageV - 0.7 * voltageV),
    );
  return { nanoseconds: seconds * 1e9, finalVoltageV };
}
function maximumResistance(
  maximumRiseNs: number,
  capacitancePf: number,
  voltageV: number,
  leakageA: number,
) {
  let lower = 0,
    upper = leakageA > 0 ? (0.3 * voltageV) / leakageA : 1e9;
  for (let index = 0; index < 100; index += 1) {
    const middle = (lower + upper) / 2,
      rise = riseTime(middle, capacitancePf, voltageV, leakageA).nanoseconds;
    if (rise !== null && rise <= maximumRiseNs) lower = middle;
    else upper = middle;
  }
  return lower;
}
function margin(
  actual: number,
  limit: number,
  requiredPercent: number,
  lowerIsBetter: boolean,
) {
  const percent = lowerIsBetter
      ? ((limit - actual) / limit) * 100
      : ((actual - limit) / limit) * 100,
    status: I2cEngineeringStatus =
      percent < 0
        ? "failed"
        : percent < requiredPercent
          ? "marginal"
          : "passed";
  return { percent, status };
}

export async function analyzeI2cBudget(input: I2cBudgetInput) {
  if (input.devices.length > I2C_MAX_DEVICES)
    throw new Error(`器件最多 ${I2C_MAX_DEVICES} 个`);
  uniqueDevices(input.devices);
  const limits = resolveI2cTimingLimits(input);
  finite(input.busVoltageV, "总线电压", Number.MIN_VALUE, 20);
  finite(input.configuredFrequencyHz, "配置频率", Number.MIN_VALUE, 10_000_000);
  finite(input.controllerClockTolerancePercent, "控制器时钟容差", 0, 50);
  finite(input.busCapacitancePf, "总线电容", Number.MIN_VALUE, 100_000);
  finite(input.capacitanceTolerancePercent, "电容容差", 0, 500);
  finite(input.pullupResistanceOhm, "上拉电阻", Number.MIN_VALUE, 10_000_000);
  finite(input.pullupTolerancePercent, "上拉电阻容差", 0, 50);
  finite(input.totalLeakageMaximumA, "总线最大漏电流", 0, 1);
  finite(input.requiredMarginPercent, "要求裕量", 0, 100);
  for (const device of input.devices) {
    finite(device.lowLevelMaximumV, `${device.name} VOL`, 0, input.busVoltageV);
    finite(device.sinkCurrentA, `${device.name}灌电流`, Number.MIN_VALUE, 1);
  }
  for (const [key, value] of Object.entries(input.measured ?? {}))
    if (value !== undefined) finite(value, `实测 ${key}`, 0, 1_000_000_000);
  const capacitanceMaximumPf =
    input.busCapacitancePf * (1 + input.capacitanceTolerancePercent / 100);
  const resistanceMinimumOhm = input.devices.length
    ? Math.max(
        ...input.devices.map(
          (device) =>
            (input.busVoltageV - device.lowLevelMaximumV) / device.sinkCurrentA,
        ),
      )
    : null;
  const resistanceMaximumOhm = maximumResistance(
    limits.maximumRiseTimeNs,
    capacitanceMaximumPf,
    input.busVoltageV,
    input.totalLeakageMaximumA,
  );
  const selectedResistanceMinimumOhm =
      input.pullupResistanceOhm * (1 - input.pullupTolerancePercent / 100),
    selectedResistanceMaximumOhm =
      input.pullupResistanceOhm * (1 + input.pullupTolerancePercent / 100);
  const typicalRise = riseTime(
      input.pullupResistanceOhm,
      input.busCapacitancePf,
      input.busVoltageV,
      input.totalLeakageMaximumA,
    ),
    worstRise = riseTime(
      selectedResistanceMaximumOhm,
      capacitanceMaximumPf,
      input.busVoltageV,
      input.totalLeakageMaximumA,
    );
  const fastestFrequencyHz =
      input.configuredFrequencyHz *
      (1 + input.controllerClockTolerancePercent / 100),
    frequency = margin(
      fastestFrequencyHz,
      limits.maximumFrequencyHz,
      input.requiredMarginPercent,
      true,
    ),
    rise =
      worstRise.nanoseconds === null
        ? { percent: -Infinity, status: "failed" as const }
        : margin(
            worstRise.nanoseconds,
            limits.maximumRiseTimeNs,
            input.requiredMarginPercent,
            true,
          );
  const lowerPullup =
      resistanceMinimumOhm === null
        ? null
        : margin(
            selectedResistanceMinimumOhm,
            resistanceMinimumOhm,
            input.requiredMarginPercent,
            false,
          ),
    upperPullup = margin(
      resistanceMaximumOhm,
      selectedResistanceMaximumOhm,
      input.requiredMarginPercent,
      false,
    );
  const findings: I2cFinding[] = [
    {
      status: frequency.status,
      code: "i2c.frequency_margin",
      title: "总线频率裕量",
      basis: `含时钟容差的最快频率 ${fastestFrequencyHz} Hz，模式上限 ${limits.maximumFrequencyHz} Hz，裕量 ${frequency.percent.toFixed(3)}%。`,
      confidence: "high",
    },
    {
      status: rise.status,
      code:
        worstRise.nanoseconds === null
          ? "i2c.high_level_unreachable"
          : "i2c.calculated_rise_margin",
      title:
        worstRise.nanoseconds === null
          ? "漏电导致高电平阈值不可达"
          : "计算上升时间裕量",
      basis:
        worstRise.nanoseconds === null
          ? `最坏电阻与漏电下终值 ${worstRise.finalVoltageV.toFixed(6)} V，不高于 0.7×VDD。`
          : `最坏计算上升时间 ${worstRise.nanoseconds.toFixed(3)} ns，上限 ${limits.maximumRiseTimeNs} ns，裕量 ${rise.percent.toFixed(3)}%。`,
      confidence: "medium",
    },
    resistanceMinimumOhm === null || lowerPullup === null
      ? {
          status: "unknown",
          code: "i2c.sink_evidence_missing",
          title: "缺少器件灌电流证据",
          basis: "未填写任何器件的 VOL/IOL 保证值，无法验证上拉电阻下限。",
          confidence: "high",
        }
      : {
          status: lowerPullup.status,
          code: "i2c.pullup_sink_margin",
          title: "器件灌电流裕量",
          basis: `电阻最小值 ${selectedResistanceMinimumOhm.toFixed(3)} Ω，要求不低于 ${resistanceMinimumOhm.toFixed(3)} Ω，裕量 ${lowerPullup.percent.toFixed(3)}%。`,
          confidence: "high",
        },
    {
      status: upperPullup.status,
      code: "i2c.pullup_rise_margin",
      title: "上拉电阻上限裕量",
      basis: `电阻最大值 ${selectedResistanceMaximumOhm.toFixed(3)} Ω，上限 ${resistanceMaximumOhm.toFixed(3)} Ω，裕量 ${upperPullup.percent.toFixed(3)}%。`,
      confidence: "medium",
    },
  ];
  const checks: Array<[keyof I2cMeasuredTiming, number, boolean, string]> = [
    ["riseTimeNs", limits.maximumRiseTimeNs, true, "上升时间"],
    ["lowTimeNs", limits.minimumLowTimeNs, false, "低电平时间"],
    ["highTimeNs", limits.minimumHighTimeNs, false, "高电平时间"],
    ["dataSetupTimeNs", limits.minimumDataSetupTimeNs, false, "数据建立时间"],
  ];
  for (const [key, limit, lowerIsBetter, title] of checks) {
    const actual = input.measured?.[key];
    if (actual === undefined) continue;
    const result = margin(
      actual,
      limit,
      input.requiredMarginPercent,
      lowerIsBetter,
    );
    findings.push({
      status: result.status,
      code: `i2c.measured_${key}`,
      title: `实测${title}裕量`,
      basis: `实测 ${actual} ns，规范限制 ${limit} ns，裕量 ${result.percent.toFixed(3)}%。`,
      confidence: "high",
    });
  }
  if (
    !input.measured ||
    Object.values(input.measured).every((value) => value === undefined)
  )
    findings.push({
      status: "unknown",
      code: "i2c.waveform_evidence_missing",
      title: "缺少波形实测证据",
      basis:
        "计算值未包含探头、走线分布参数、输入滤波与控制器实际占空比；建议填入示波器或逻辑分析仪测量值。",
      confidence: "high",
    });
  const overallStatus: I2cEngineeringStatus = findings.some(
    (item) => item.status === "failed",
  )
    ? "failed"
    : findings.some((item) => item.status === "unknown")
      ? "unknown"
      : findings.some((item) => item.status === "marginal")
        ? "marginal"
        : "passed";
  return {
    schemaVersion: I2C_BUDGET_SCHEMA_VERSION,
    toolId: "i2c-budget",
    toolVersion: "1.0.0",
    algorithmId: I2C_BUDGET_ALGORITHM.id,
    algorithmVersion: I2C_BUDGET_ALGORITHM.version,
    calculatedAt: new Date().toISOString(),
    inputDigest: await i2cInputDigest(input),
    input,
    limits,
    result: {
      capacitanceMaximumPf,
      resistanceMinimumOhm,
      resistanceMaximumOhm,
      selectedResistanceMinimumOhm,
      selectedResistanceMaximumOhm,
      typicalRiseTimeNs: typicalRise.nanoseconds,
      worstRiseTimeNs: worstRise.nanoseconds,
      worstFinalHighVoltageV: worstRise.finalVoltageV,
      fastestFrequencyHz,
      lowLevelCurrentMaximumA:
        input.busVoltageV / selectedResistanceMinimumOhm +
        input.totalLeakageMaximumA,
      pullupPowerMaximumW:
        input.busVoltageV ** 2 / selectedResistanceMinimumOhm,
    },
    findings,
    overallStatus,
    unknowns: findings
      .filter((item) => item.status === "unknown")
      .map((item) => item.basis),
    assumptions: [
      "上升时间按集中总线电容与一阶 RC 模型计算，并显式计入恒定最大漏电流。",
      "器件灌电流约束按数据手册保证的 VOL/IOL 点检查。",
    ],
    boundaries: [
      "计算不能替代板上波形测量；未建模走线分布参数、振铃、串扰、探头负载和器件输入滤波。",
      "具体器件和控制器更严格的限制应使用自定义模式录入。",
    ],
  };
}

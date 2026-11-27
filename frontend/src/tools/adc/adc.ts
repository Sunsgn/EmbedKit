import { calculateAdc as calculateAdcDomain } from '../../utils/embeddedTools';

export const calculateAdc = calculateAdcDomain;

export interface AdcEngineeringInput {
  bits: number; referenceVoltage: number; referenceTolerancePercent: number; raw: number;
  resistorTop: number; resistorBottom: number; resistorTolerancePercent: number;
  samplingCapacitancePf?: number; sampleTimeNs?: number;
  calibration?: { lowCode: number; lowVoltage: number; highCode: number; highVoltage: number };
}

export function analyzeAdcMeasurement(input: AdcEngineeringInput) {
  const { bits, referenceVoltage, referenceTolerancePercent, raw, resistorTop, resistorBottom, resistorTolerancePercent } = input;
  const nominal = calculateAdc(bits, referenceVoltage, raw, resistorTop, resistorBottom);
  if (!Number.isFinite(referenceTolerancePercent) || referenceTolerancePercent < 0 || referenceTolerancePercent > 100) throw new Error('参考电压容差必须在 0% 到 100% 之间');
  if (!Number.isFinite(resistorTolerancePercent) || resistorTolerancePercent < 0 || resistorTolerancePercent >= 100) throw new Error('电阻容差必须在 0%（含）到 100%（不含）之间');
  const codeMin = Math.max(0, raw - 0.5), codeMax = Math.min(nominal.maxCode, raw + 0.5);
  const refMin = referenceVoltage * (1 - referenceTolerancePercent / 100), refMax = referenceVoltage * (1 + referenceTolerancePercent / 100);
  const rtMin = resistorTop * (1 - resistorTolerancePercent / 100), rtMax = resistorTop * (1 + resistorTolerancePercent / 100);
  const rbMin = resistorBottom * (1 - resistorTolerancePercent / 100), rbMax = resistorBottom * (1 + resistorTolerancePercent / 100);
  const pinVoltageRange = { minimum: codeMin / nominal.maxCode * refMin, maximum: codeMax / nominal.maxCode * refMax };
  const sourceVoltageRange = { minimum: pinVoltageRange.minimum * (rtMin + rbMax) / rbMax, maximum: pinVoltageRange.maximum * (rtMax + rbMin) / rbMin };
  const theveninOhms = resistorTop * resistorBottom / (resistorTop + resistorBottom);
  let settling: { timeConstantNs: number; requiredTimeNs: number; availableTimeNs: number; settled: boolean; residualLsb: number } | undefined;
  if (input.samplingCapacitancePf !== undefined || input.sampleTimeNs !== undefined) {
    if (!Number.isFinite(input.samplingCapacitancePf) || input.samplingCapacitancePf! <= 0 || !Number.isFinite(input.sampleTimeNs) || input.sampleTimeNs! <= 0) throw new Error('采样电容和采样时间必须同时为大于 0 的有限数');
    const timeConstantNs = theveninOhms * input.samplingCapacitancePf! / 1000, requiredTimeNs = Math.log(2 ** (bits + 1)) * timeConstantNs;
    settling = { timeConstantNs, requiredTimeNs, availableTimeNs: input.sampleTimeNs!, settled: input.sampleTimeNs! >= requiredTimeNs, residualLsb: Math.exp(-input.sampleTimeNs! / timeConstantNs) * 2 ** bits };
  }
  let calibratedVoltage: number | undefined;
  if (input.calibration) {
    const { lowCode, lowVoltage, highCode, highVoltage } = input.calibration;
    if (![lowCode, lowVoltage, highCode, highVoltage].every(Number.isFinite) || lowCode < 0 || highCode > nominal.maxCode || highCode <= lowCode) throw new Error('两点校准必须使用递增且在 ADC 量程内的两个码值');
    calibratedVoltage = lowVoltage + (raw - lowCode) * (highVoltage - lowVoltage) / (highCode - lowCode);
  }
  const dividerCurrentA = nominal.sourceVoltage / (resistorTop + resistorBottom);
  return { schema: 'embedkit.adc-engineering.v1' as const, version: 1 as const, nominal, pinVoltageRange, sourceVoltageRange, theveninOhms, settling, calibratedVoltage, dividerCurrentA, resistorTopPowerW: dividerCurrentA ** 2 * resistorTop, resistorBottomPowerW: dividerCurrentA ** 2 * resistorBottom, boundary: '范围仅组合量化 ±0.5 LSB、参考源和电阻标称容差；不包含 ADC INL/DNL、漏电、温漂、PCB 污染、保护器件或参考源动态误差。采样风险只使用用户明确输入的采样电容与采样时间。' };
}

export function adcEngineeringCsv(result: ReturnType<typeof analyzeAdcMeasurement>) {
  return ['metric,value,unit', `pin_voltage_min,${result.pinVoltageRange.minimum},V`, `pin_voltage_max,${result.pinVoltageRange.maximum},V`, `source_voltage_min,${result.sourceVoltageRange.minimum},V`, `source_voltage_max,${result.sourceVoltageRange.maximum},V`, `thevenin_impedance,${result.theveninOhms},ohm`, `divider_current,${result.dividerCurrentA},A`, `top_resistor_power,${result.resistorTopPowerW},W`, `bottom_resistor_power,${result.resistorBottomPowerW},W`, `calibrated_voltage,${result.calibratedVoltage ?? ''},V`, `settling_required,${result.settling?.requiredTimeNs ?? ''},ns`, `settling_residual,${result.settling?.residualLsb ?? ''},LSB`].join('\n');
}

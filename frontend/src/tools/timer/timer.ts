import { calculateTimerPwm as calculateTimerPwmDomain } from '../../utils/embeddedTools';

export const calculateTimerPwm = calculateTimerPwmDomain;

export type TimerCountMode = 'edge-aligned' | 'center-aligned';
export interface TimerSearchInput { timerClockHz: number; targetFrequencyHz: number; targetDutyPercent: number; maxPrescaler: number; maxAutoReload: number; countMode: TimerCountMode; maxResults?: number }
export interface TimerCandidate { prescaler: number; autoReload: number; compare: number; actualFrequencyHz: number; frequencyErrorHz: number; errorPpm: number; actualDutyPercent: number; dutyErrorPercent: number; dutySteps: number; counterClockHz: number }

export function findTimerPwmCandidates(input: TimerSearchInput) {
  const { timerClockHz, targetFrequencyHz, targetDutyPercent, maxPrescaler, maxAutoReload, countMode } = input, maxResults = input.maxResults ?? 20;
  if (!Number.isFinite(timerClockHz) || timerClockHz <= 0) throw new Error('定时器时钟必须大于 0');
  if (!Number.isFinite(targetFrequencyHz) || targetFrequencyHz <= 0) throw new Error('目标频率必须大于 0');
  if (!Number.isFinite(targetDutyPercent) || targetDutyPercent < 0 || targetDutyPercent > 100) throw new Error('目标占空比必须在 0% 到 100% 之间');
  if (![maxPrescaler, maxAutoReload].every(Number.isInteger) || maxPrescaler < 0 || maxAutoReload < 0) throw new Error('PSC/ARR 最大值必须是非负整数');
  if (maxPrescaler > 1_000_000) throw new Error('单次最多扫描 1,000,001 个 PSC，请缩小 PSC 范围');
  if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 100) throw new Error('候选数量必须在 1 到 100 之间');
  const modeFactor = countMode === 'center-aligned' ? 2 : countMode === 'edge-aligned' ? 1 : 0;
  if (!modeFactor) throw new Error('不支持的计数模式');
  const candidates = new Map<string, TimerCandidate>();
  for (let prescaler = 0; prescaler <= maxPrescaler; prescaler += 1) {
    const idealTicks = timerClockHz / (targetFrequencyHz * modeFactor * (prescaler + 1));
    for (const ticks of new Set([Math.floor(idealTicks), Math.ceil(idealTicks)])) {
      if (ticks < 1 || ticks > maxAutoReload + 1) continue;
      const autoReload = ticks - 1, compare = Math.max(0, Math.min(ticks, Math.round(ticks * targetDutyPercent / 100)));
      const actualFrequencyHz = timerClockHz / ((prescaler + 1) * ticks * modeFactor), actualDutyPercent = compare / ticks * 100;
      candidates.set(`${prescaler}:${autoReload}`, { prescaler, autoReload, compare, actualFrequencyHz, frequencyErrorHz: actualFrequencyHz - targetFrequencyHz, errorPpm: Math.abs(actualFrequencyHz - targetFrequencyHz) / targetFrequencyHz * 1_000_000, actualDutyPercent, dutyErrorPercent: actualDutyPercent - targetDutyPercent, dutySteps: ticks, counterClockHz: timerClockHz / (prescaler + 1) });
    }
  }
  const rows = [...candidates.values()].sort((left, right) => left.errorPpm - right.errorPpm || right.dutySteps - left.dutySteps || left.prescaler - right.prescaler).slice(0, maxResults);
  if (!rows.length) throw new Error('当前时钟、目标频率和寄存器范围没有可实现的候选');
  return { schema: 'embedkit.timer-pwm-candidates.v1' as const, version: 1 as const, input: { timerClockHz, targetFrequencyHz, targetDutyPercent, maxPrescaler, maxAutoReload, countMode }, candidates: rows, boundary: '候选按频率绝对误差、占空比分辨率和较小 PSC 排序；未计入具体芯片的时钟树、死区、重复计数、更新事件和寄存器影子装载规则。' };
}

export function timerCandidatesCsv(result: ReturnType<typeof findTimerPwmCandidates>) {
  const header = ['rank', 'psc', 'arr', 'ccr', 'actual_frequency_hz', 'frequency_error_hz', 'error_ppm', 'actual_duty_percent', 'duty_error_percent', 'duty_steps', 'counter_clock_hz'];
  return [header, ...result.candidates.map((item, index) => [index + 1, item.prescaler, item.autoReload, item.compare, item.actualFrequencyHz, item.frequencyErrorHz, item.errorPpm, item.actualDutyPercent, item.dutyErrorPercent, item.dutySteps, item.counterClockHz])].map(row => row.join(',')).join('\n');
}

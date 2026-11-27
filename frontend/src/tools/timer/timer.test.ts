import { describe, expect, it } from 'vitest';
import { calculateTimerPwm, findTimerPwmCandidates, timerCandidatesCsv } from './timer';

describe('timer and PWM tool domain', () => {
  it('calculates counter frequency, PWM frequency and duty cycle', () => {
    expect(calculateTimerPwm(72_000_000, 71, 999, 250)).toEqual({
      counterClockHz: 1_000_000,
      frequencyHz: 1_000,
      periodUs: 1_000,
      dutyPercent: 25,
      resolutionNs: 1_000,
    });
  });

  it('supports zero and full duty-cycle boundaries', () => {
    expect(calculateTimerPwm(1_000_000, 0, 999, 0).dutyPercent).toBe(0);
    expect(calculateTimerPwm(1_000_000, 0, 999, 1000).dutyPercent).toBe(100);
  });

  it('rejects invalid clock and register values', () => {
    expect(() => calculateTimerPwm(0, 0, 0, 0)).toThrow('大于 0');
    expect(() => calculateTimerPwm(1_000_000, -1, 999, 0)).toThrow('非负整数');
    expect(() => calculateTimerPwm(1_000_000, 0.5, 999, 0)).toThrow('非负整数');
    expect(() => calculateTimerPwm(1_000_000, 0, 999, 1001)).toThrow('ARR + 1');
  });

  it('finds exact edge-aligned candidates and ranks higher resolution first', () => {
    const result = findTimerPwmCandidates({ timerClockHz: 72_000_000, targetFrequencyHz: 1000, targetDutyPercent: 25, maxPrescaler: 65535, maxAutoReload: 65535, countMode: 'edge-aligned' });
    expect(result.candidates[0]).toMatchObject({ prescaler: 1, autoReload: 35999, compare: 9000, actualFrequencyHz: 1000, actualDutyPercent: 25, errorPpm: 0 });
    expect(result.candidates[0].dutySteps).toBeGreaterThan(result.candidates[1].dutySteps);
    expect(timerCandidatesCsv(result)).toContain('actual_frequency_hz');
  });

  it('applies the center-aligned factor and reports impossible ranges', () => {
    const centered = findTimerPwmCandidates({ timerClockHz: 1_000_000, targetFrequencyHz: 1000, targetDutyPercent: 50, maxPrescaler: 10, maxAutoReload: 999, countMode: 'center-aligned' });
    expect(centered.candidates[0]).toMatchObject({ prescaler: 0, autoReload: 499, compare: 250, actualFrequencyHz: 1000 });
    expect(() => findTimerPwmCandidates({ timerClockHz: 1_000_000, targetFrequencyHz: 0.001, targetDutyPercent: 50, maxPrescaler: 0, maxAutoReload: 99, countMode: 'edge-aligned' })).toThrow('没有可实现');
  });

  it('enforces search resource and input limits', () => {
    expect(() => findTimerPwmCandidates({ timerClockHz: 1, targetFrequencyHz: 1, targetDutyPercent: 101, maxPrescaler: 0, maxAutoReload: 1, countMode: 'edge-aligned' })).toThrow('0% 到 100%');
    expect(() => findTimerPwmCandidates({ timerClockHz: 1, targetFrequencyHz: 1, targetDutyPercent: 50, maxPrescaler: 1_000_001, maxAutoReload: 1, countMode: 'edge-aligned' })).toThrow('最多扫描');
  });
});

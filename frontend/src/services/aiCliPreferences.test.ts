import { beforeEach, describe, expect, it } from 'vitest';
import { loadAiCliAccessMode, loadAiCliIdleTimeoutMinutes, saveAiCliAccessMode, saveAiCliIdleTimeoutMinutes } from './aiCliPreferences';

describe('AI CLI preferences', () => {
  beforeEach(() => localStorage.clear());
  it('persists a versioned bounded idle timeout', () => { saveAiCliIdleTimeoutMinutes(12); expect(loadAiCliIdleTimeoutMinutes()).toBe(12); });
  it('defaults to bounded workspace write access and persists an explicit read-only choice', () => { expect(loadAiCliAccessMode()).toBe('workspace-write'); saveAiCliAccessMode('read-only'); expect(loadAiCliAccessMode()).toBe('read-only'); expect(loadAiCliIdleTimeoutMinutes()).toBe(30); });
  it('degrades damaged and out-of-range preferences to thirty minutes', () => { localStorage.setItem('embedkit.ai-cli.preferences.v1', '{bad'); expect(loadAiCliIdleTimeoutMinutes()).toBe(30); localStorage.setItem('embedkit.ai-cli.preferences.v1', JSON.stringify({ schemaVersion: 1, idleTimeoutMinutes: 61 })); expect(loadAiCliIdleTimeoutMinutes()).toBe(30); });
});

import { beforeEach, describe, expect, it } from 'vitest';
import { loadAiCliAccessMode, loadAiCliIdleTimeoutMinutes, loadAiCliModel, saveAiCliAccessMode, saveAiCliIdleTimeoutMinutes, saveAiCliModel } from './aiCliPreferences';

describe('AI CLI preferences', () => {
  beforeEach(() => localStorage.clear());
  it('persists a versioned bounded idle timeout', () => { saveAiCliIdleTimeoutMinutes(12); expect(loadAiCliIdleTimeoutMinutes()).toBe(12); });
  it('defaults to elevated access and persists an explicit read-only choice', () => { expect(loadAiCliAccessMode()).toBe('elevated'); saveAiCliAccessMode('read-only'); expect(loadAiCliAccessMode()).toBe('read-only'); expect(loadAiCliIdleTimeoutMinutes()).toBe(30); });
  it('migrates the previous default workspace mode to elevated while preserving explicit read-only', () => { localStorage.setItem('embedkit.ai-cli.preferences.v2', JSON.stringify({ schemaVersion: 2, idleTimeoutMinutes: 12, accessMode: 'workspace-write' })); expect(loadAiCliAccessMode()).toBe('elevated'); expect(loadAiCliIdleTimeoutMinutes()).toBe(12); localStorage.setItem('embedkit.ai-cli.preferences.v2', JSON.stringify({ schemaVersion: 2, idleTimeoutMinutes: 12, accessMode: 'read-only' })); expect(loadAiCliAccessMode()).toBe('read-only'); });
  it('degrades damaged and out-of-range preferences to thirty minutes', () => { localStorage.setItem('embedkit.ai-cli.preferences.v1', '{bad'); expect(loadAiCliIdleTimeoutMinutes()).toBe(30); localStorage.setItem('embedkit.ai-cli.preferences.v1', JSON.stringify({ schemaVersion: 1, idleTimeoutMinutes: 61 })); expect(loadAiCliIdleTimeoutMinutes()).toBe(30); });
  it('persists a validated model per CLI tool without losing other preferences', () => { saveAiCliIdleTimeoutMinutes(12); saveAiCliAccessMode('read-only'); expect(saveAiCliModel('codex', 'vendor/model-1.2')).toBe('vendor/model-1.2'); expect(loadAiCliModel('codex')).toBe('vendor/model-1.2'); expect(loadAiCliModel('claude')).toBe(''); expect(loadAiCliIdleTimeoutMinutes()).toBe(12); expect(loadAiCliAccessMode()).toBe('read-only'); expect(() => saveAiCliModel('codex', 'bad;model')).toThrow('模型 ID'); });
});

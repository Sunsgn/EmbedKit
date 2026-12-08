import type { AiCliAccessMode } from './aiCli';
export const AI_CLI_IDLE_TIMEOUT_MINUTES = Object.freeze({ min: 1, max: 60, default: 30 });
const STORAGE_KEY = 'embedkit.ai-cli.preferences.v3', LEGACY_STORAGE_KEY = 'embedkit.ai-cli.preferences.v2', OLDEST_STORAGE_KEY = 'embedkit.ai-cli.preferences.v1';

const validMinutes = (value: unknown) => Number.isInteger(value) && Number(value) >= AI_CLI_IDLE_TIMEOUT_MINUTES.min && Number(value) <= AI_CLI_IDLE_TIMEOUT_MINUTES.max;

export function loadAiCliIdleTimeoutMinutes() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY) || localStorage.getItem(OLDEST_STORAGE_KEY) || 'null');
    return (value?.schemaVersion === 3 || value?.schemaVersion === 2 || value?.schemaVersion === 1) && validMinutes(value.idleTimeoutMinutes) ? Number(value.idleTimeoutMinutes) : AI_CLI_IDLE_TIMEOUT_MINUTES.default;
  } catch { return AI_CLI_IDLE_TIMEOUT_MINUTES.default; }
}

export function saveAiCliIdleTimeoutMinutes(value: number) {
  if (!validMinutes(value)) throw new Error(`AI CLI idle timeout must be ${AI_CLI_IDLE_TIMEOUT_MINUTES.min}-${AI_CLI_IDLE_TIMEOUT_MINUTES.max} minutes`);
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ schemaVersion: 3, idleTimeoutMinutes: value, accessMode: loadAiCliAccessMode() }));
}

export function loadAiCliAccessMode(): AiCliAccessMode {
  try {
    const current = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (current?.schemaVersion === 3 && (current.accessMode === 'read-only' || current.accessMode === 'workspace-write' || current.accessMode === 'elevated')) return current.accessMode;
    const legacy = JSON.parse(localStorage.getItem(LEGACY_STORAGE_KEY) || 'null');
    if (legacy?.schemaVersion === 2 && legacy.accessMode === 'read-only') return 'read-only';
    return 'elevated';
  } catch { return 'elevated'; }
}

export function saveAiCliAccessMode(accessMode: AiCliAccessMode) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ schemaVersion: 3, idleTimeoutMinutes: loadAiCliIdleTimeoutMinutes(), accessMode }));
}

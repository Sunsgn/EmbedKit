import type { AiCliAccessMode } from './aiCli';
export const AI_CLI_IDLE_TIMEOUT_MINUTES = Object.freeze({ min: 1, max: 60, default: 30 });
const STORAGE_KEY = 'embedkit.ai-cli.preferences.v2', LEGACY_STORAGE_KEY = 'embedkit.ai-cli.preferences.v1';

const validMinutes = (value: unknown) => Number.isInteger(value) && Number(value) >= AI_CLI_IDLE_TIMEOUT_MINUTES.min && Number(value) <= AI_CLI_IDLE_TIMEOUT_MINUTES.max;

export function loadAiCliIdleTimeoutMinutes() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY) || 'null');
    return (value?.schemaVersion === 2 || value?.schemaVersion === 1) && validMinutes(value.idleTimeoutMinutes) ? Number(value.idleTimeoutMinutes) : AI_CLI_IDLE_TIMEOUT_MINUTES.default;
  } catch { return AI_CLI_IDLE_TIMEOUT_MINUTES.default; }
}

export function saveAiCliIdleTimeoutMinutes(value: number) {
  if (!validMinutes(value)) throw new Error(`AI CLI idle timeout must be ${AI_CLI_IDLE_TIMEOUT_MINUTES.min}-${AI_CLI_IDLE_TIMEOUT_MINUTES.max} minutes`);
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ schemaVersion: 2, idleTimeoutMinutes: value, accessMode: loadAiCliAccessMode() }));
}

export function loadAiCliAccessMode(): AiCliAccessMode {
  try { const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); return value?.schemaVersion === 2 && (value.accessMode === 'read-only' || value.accessMode === 'workspace-write') ? value.accessMode : 'workspace-write'; }
  catch { return 'workspace-write'; }
}

export function saveAiCliAccessMode(accessMode: AiCliAccessMode) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ schemaVersion: 2, idleTimeoutMinutes: loadAiCliIdleTimeoutMinutes(), accessMode }));
}

export const AI_CLI_IDLE_TIMEOUT_MINUTES = Object.freeze({ min: 1, max: 60, default: 30 });
const STORAGE_KEY = 'embedkit.ai-cli.preferences.v1';

const validMinutes = (value: unknown) => Number.isInteger(value) && Number(value) >= AI_CLI_IDLE_TIMEOUT_MINUTES.min && Number(value) <= AI_CLI_IDLE_TIMEOUT_MINUTES.max;

export function loadAiCliIdleTimeoutMinutes() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    return value?.schemaVersion === 1 && validMinutes(value.idleTimeoutMinutes) ? Number(value.idleTimeoutMinutes) : AI_CLI_IDLE_TIMEOUT_MINUTES.default;
  } catch { return AI_CLI_IDLE_TIMEOUT_MINUTES.default; }
}

export function saveAiCliIdleTimeoutMinutes(value: number) {
  if (!validMinutes(value)) throw new Error(`AI CLI idle timeout must be ${AI_CLI_IDLE_TIMEOUT_MINUTES.min}-${AI_CLI_IDLE_TIMEOUT_MINUTES.max} minutes`);
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ schemaVersion: 1, idleTimeoutMinutes: value }));
}

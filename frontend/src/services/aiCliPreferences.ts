import type { AiCliAccessMode } from './aiCli';
export const AI_CLI_IDLE_TIMEOUT_MINUTES = Object.freeze({ min: 1, max: 60, default: 30 });
const STORAGE_KEY = 'embedkit.ai-cli.preferences.v4', PREVIOUS_STORAGE_KEY = 'embedkit.ai-cli.preferences.v3', LEGACY_STORAGE_KEY = 'embedkit.ai-cli.preferences.v2', OLDEST_STORAGE_KEY = 'embedkit.ai-cli.preferences.v1';
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const TOOL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

const validMinutes = (value: unknown) => Number.isInteger(value) && Number(value) >= AI_CLI_IDLE_TIMEOUT_MINUTES.min && Number(value) <= AI_CLI_IDLE_TIMEOUT_MINUTES.max;
const validAccessMode = (value: unknown): value is AiCliAccessMode => value === 'read-only' || value === 'workspace-write' || value === 'elevated';
const readCurrent = () => { try { const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); return value?.schemaVersion === 4 ? value : null; } catch { return null; } };
const writeCurrent = (patch: Record<string, unknown>) => { const current = readCurrent(); localStorage.setItem(STORAGE_KEY, JSON.stringify({ schemaVersion: 4, idleTimeoutMinutes: current && validMinutes(current.idleTimeoutMinutes) ? current.idleTimeoutMinutes : loadAiCliIdleTimeoutMinutes(), accessMode: current && validAccessMode(current.accessMode) ? current.accessMode : loadAiCliAccessMode(), toolId: typeof current?.toolId === 'string' && TOOL_ID_PATTERN.test(current.toolId) ? current.toolId : '', models: current?.models && typeof current.models === 'object' ? current.models : {}, ...patch })); };

export function clearAiCliPreferences(): void {
  for (const key of [STORAGE_KEY, PREVIOUS_STORAGE_KEY, LEGACY_STORAGE_KEY, OLDEST_STORAGE_KEY]) localStorage.removeItem(key);
}

export function loadAiCliIdleTimeoutMinutes() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || localStorage.getItem(PREVIOUS_STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY) || localStorage.getItem(OLDEST_STORAGE_KEY) || 'null');
    return (value?.schemaVersion === 4 || value?.schemaVersion === 3 || value?.schemaVersion === 2 || value?.schemaVersion === 1) && validMinutes(value.idleTimeoutMinutes) ? Number(value.idleTimeoutMinutes) : AI_CLI_IDLE_TIMEOUT_MINUTES.default;
  } catch { return AI_CLI_IDLE_TIMEOUT_MINUTES.default; }
}

export function saveAiCliIdleTimeoutMinutes(value: number) {
  if (!validMinutes(value)) throw new Error(`AI CLI idle timeout must be ${AI_CLI_IDLE_TIMEOUT_MINUTES.min}-${AI_CLI_IDLE_TIMEOUT_MINUTES.max} minutes`);
  writeCurrent({ idleTimeoutMinutes: value });
}

export function loadAiCliAccessMode(): AiCliAccessMode {
  try {
    const current = JSON.parse(localStorage.getItem(STORAGE_KEY) || localStorage.getItem(PREVIOUS_STORAGE_KEY) || 'null');
    if ((current?.schemaVersion === 4 || current?.schemaVersion === 3) && validAccessMode(current.accessMode)) return current.accessMode;
    const legacy = JSON.parse(localStorage.getItem(LEGACY_STORAGE_KEY) || 'null');
    if (legacy?.schemaVersion === 2 && legacy.accessMode === 'read-only') return 'read-only';
    return 'elevated';
  } catch { return 'elevated'; }
}

export function saveAiCliAccessMode(accessMode: AiCliAccessMode) {
  writeCurrent({ accessMode });
}

export function loadAiCliToolId() {
  const value = readCurrent()?.toolId;
  return typeof value === 'string' && (!value || TOOL_ID_PATTERN.test(value)) ? value : '';
}

export function saveAiCliToolId(toolId: string) {
  if (toolId && !TOOL_ID_PATTERN.test(toolId)) throw new Error('AI CLI 工具 ID 无效');
  writeCurrent({ toolId });
  return toolId;
}

export function loadAiCliModel(toolId: string) {
  const models = readCurrent()?.models;
  const value = models && typeof models === 'object' ? models[toolId] : '';
  return typeof value === 'string' && (!value || MODEL_PATTERN.test(value)) ? value : '';
}

export function saveAiCliModel(toolId: string, value: string) {
  const model = value.trim();
  if (!toolId || (model && !MODEL_PATTERN.test(model))) throw new Error('模型 ID 只能包含字母、数字、点、下划线、冒号、斜杠或连字符，最长 128 个字符');
  const models = { ...(readCurrent()?.models ?? {}), [toolId]: model };
  writeCurrent({ models });
  return model;
}

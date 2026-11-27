import { analyzeBatteryBudget, type BatteryBudgetInput } from './batteryBudget';

export const BATTERY_STORAGE_KEY = 'embedkit.battery-budget-presets', BATTERY_STORAGE_SCHEMA = 'embedkit.battery-budget-presets', BATTERY_STORAGE_VERSION = 1;
export const BATTERY_MAX_PRESETS = 30, BATTERY_MAX_PRESET_BYTES = 256 * 1024, BATTERY_MAX_STORAGE_BYTES = 2 * 1024 * 1024;
export interface BatteryBudgetPreset { id: string; name: string; updatedAt: string; input: BatteryBudgetInput }
interface Envelope { schema: typeof BATTERY_STORAGE_SCHEMA; version: typeof BATTERY_STORAGE_VERSION; items: BatteryBudgetPreset[] }

const bytes = (value: string) => new TextEncoder().encode(value).length;
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
function inputShape(value: unknown): value is BatteryBudgetInput { return record(value) && typeof value.name === 'string' && typeof value.targetRuntimeDays === 'number' && record(value.pack) && Array.isArray(value.rails) && Array.isArray(value.loads) && Array.isArray(value.peakScenarios); }
function preset(value: unknown): BatteryBudgetPreset | null { if (!record(value) || typeof value.id !== 'string' || typeof value.name !== 'string' || typeof value.updatedAt !== 'string' || !inputShape(value.input)) return null; return { id: value.id, name: value.name, updatedAt: value.updatedAt, input: value.input }; }
const empty = (): Envelope => ({ schema: BATTERY_STORAGE_SCHEMA, version: BATTERY_STORAGE_VERSION, items: [] });
function read(storage: Storage): Envelope {
  try {
    const parsed = JSON.parse(storage.getItem(BATTERY_STORAGE_KEY) || 'null') as unknown;
    if (!record(parsed) || parsed.schema !== BATTERY_STORAGE_SCHEMA) return empty();
    const source = parsed.version === 1 && Array.isArray(parsed.items) ? parsed.items : parsed.version === 0 && Array.isArray(parsed.presets) ? parsed.presets.map(item => record(item) && !('input' in item) && 'config' in item ? { ...item, input: item.config } : item) : [];
    return { schema: BATTERY_STORAGE_SCHEMA, version: BATTERY_STORAGE_VERSION, items: source.map(preset).filter((item): item is BatteryBudgetPreset => item !== null).slice(0, BATTERY_MAX_PRESETS) };
  } catch { return empty(); }
}
function write(envelope: Envelope, storage: Storage) { const serialized = JSON.stringify(envelope); if (bytes(serialized) > BATTERY_MAX_STORAGE_BYTES) throw new Error('电池方案存储超过 2 MiB 上限，请先导出并删除旧方案'); try { storage.setItem(BATTERY_STORAGE_KEY, serialized); } catch (reason) { throw new Error(`电池方案保存失败，浏览器存储空间可能不足：${reason instanceof Error ? reason.message : String(reason)}`); } }

export function listBatteryBudgetPresets(storage: Storage = localStorage) { return read(storage).items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)); }
export async function saveBatteryBudgetPreset(name: string, input: BatteryBudgetInput, storage: Storage = localStorage, id?: string) {
  const cleanName = name.trim(); if (!cleanName || cleanName.length > 80) throw new Error('方案名称必须是 1 到 80 个字符'); await analyzeBatteryBudget(input);
  if (bytes(JSON.stringify(input)) > BATTERY_MAX_PRESET_BYTES) throw new Error('单个电池方案超过 256 KiB 上限');
  const envelope = read(storage), presetId = id || `battery-${Date.now()}-${Math.random().toString(16).slice(2)}`, saved: BatteryBudgetPreset = { id: presetId, name: cleanName, updatedAt: new Date().toISOString(), input: structuredClone(input) };
  const items = [saved, ...envelope.items.filter(item => item.id !== presetId)].slice(0, BATTERY_MAX_PRESETS); write({ ...envelope, items }, storage); return saved;
}
export function deleteBatteryBudgetPreset(id: string, storage: Storage = localStorage) { const envelope = read(storage); write({ ...envelope, items: envelope.items.filter(item => item.id !== id) }, storage); }
export function importBatteryBudgetInput(value: unknown) { if (!record(value)) throw new Error('导入内容必须是 JSON 对象'); const candidate = value.toolId === 'battery-budget' && inputShape(value.input) ? value.input : inputShape(value) ? value : null; if (!candidate) throw new Error('JSON 不包含兼容的电池预算输入'); return structuredClone(candidate); }

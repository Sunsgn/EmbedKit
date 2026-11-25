const STORAGE_KEY = 'embedkit.light-tool-presets';
const SCHEMA = 'embedkit.light-tool-presets';
const VERSION = 1;
const MAX_TOTAL_PRESETS = 64;
const MAX_TOOL_PRESETS = 20;
const MAX_PRESET_BYTES = 32 * 1024;
const MAX_STORAGE_BYTES = 256 * 1024;

interface StoredPreset {
  id: string;
  toolId: string;
  name: string;
  updatedAt: string;
  value: unknown;
}

interface PresetEnvelope {
  schema: typeof SCHEMA;
  version: typeof VERSION;
  items: StoredPreset[];
}

export interface ToolPreset<T> extends Omit<StoredPreset, 'value'> {
  value: T;
}

export type PresetNormalizer<T> = (value: unknown) => T | null;

const emptyEnvelope = (): PresetEnvelope => ({ schema: SCHEMA, version: VERSION, items: [] });
const bytes = (value: string) => new TextEncoder().encode(value).length;

function readEnvelope(storage: Storage): PresetEnvelope {
  try {
    const parsed = JSON.parse(storage.getItem(STORAGE_KEY) || 'null') as Partial<PresetEnvelope> | null;
    if (!parsed || parsed.schema !== SCHEMA || parsed.version !== VERSION || !Array.isArray(parsed.items)) return emptyEnvelope();
    return { schema: SCHEMA, version: VERSION, items: parsed.items.filter(item => item && typeof item.id === 'string' && typeof item.toolId === 'string' && typeof item.name === 'string' && typeof item.updatedAt === 'string').slice(0, MAX_TOTAL_PRESETS) };
  } catch { return emptyEnvelope(); }
}

export function listToolPresets<T>(toolId: string, normalize: PresetNormalizer<T>, storage: Storage = localStorage): ToolPreset<T>[] {
  return readEnvelope(storage).items
    .filter(item => item.toolId === toolId)
    .map(item => ({ ...item, value: normalize(item.value) }))
    .filter((item): item is ToolPreset<T> => item.value !== null)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_TOOL_PRESETS);
}

export function saveToolPreset<T>(toolId: string, name: string, value: T, normalize: PresetNormalizer<T>, storage: Storage = localStorage, id?: string): ToolPreset<T> {
  const cleanName = name.trim();
  if (!cleanName || cleanName.length > 60) throw new Error('预设名称必须是 1 到 60 个字符');
  const normalized = normalize(value);
  if (normalized === null) throw new Error('预设参数无效');
  if (bytes(JSON.stringify(normalized)) > MAX_PRESET_BYTES) throw new Error('单个预设超过 32 KiB 上限');
  const now = new Date().toISOString(), presetId = id || `${toolId}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const saved: StoredPreset = { id: presetId, toolId, name: cleanName, updatedAt: now, value: normalized };
  const envelope = readEnvelope(storage);
  const sameTool = envelope.items.filter(item => item.toolId === toolId && item.id !== presetId);
  const otherTools = envelope.items.filter(item => item.toolId !== toolId);
  const next: PresetEnvelope = { schema: SCHEMA, version: VERSION, items: [saved, ...sameTool].slice(0, MAX_TOOL_PRESETS).concat(otherTools).slice(0, MAX_TOTAL_PRESETS) };
  const serialized = JSON.stringify(next);
  if (bytes(serialized) > MAX_STORAGE_BYTES) throw new Error('工具预设存储超过 256 KiB 上限，请删除旧预设后重试');
  storage.setItem(STORAGE_KEY, serialized);
  return { ...saved, value: normalized };
}

export function deleteToolPreset(toolId: string, id: string, storage: Storage = localStorage) {
  const envelope = readEnvelope(storage);
  storage.setItem(STORAGE_KEY, JSON.stringify({ ...envelope, items: envelope.items.filter(item => item.toolId !== toolId || item.id !== id) }));
}

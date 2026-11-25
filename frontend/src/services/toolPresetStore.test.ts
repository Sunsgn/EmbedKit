import { describe, expect, it } from 'vitest';
import { deleteToolPreset, listToolPresets, saveToolPreset } from './toolPresetStore';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return { get length() { return values.size; }, clear: () => values.clear(), getItem: key => values.get(key) ?? null, key: index => [...values.keys()][index] ?? null, removeItem: key => { values.delete(key); }, setItem: (key, value) => { values.set(key, value); } };
}

const normalize = (value: unknown) => typeof value === 'object' && value !== null && typeof (value as { width?: unknown }).width === 'number' ? { width: (value as { width: number }).width } : null;

describe('light tool preset store', () => {
  it('isolates tools, updates a preset and deletes it', () => {
    const storage = memoryStorage();
    const first = saveToolPreset('crc', '设备协议', { width: 16 }, normalize, storage);
    saveToolPreset('frame', '帧结构', { width: 8 }, normalize, storage);
    const updated = saveToolPreset('crc', '设备协议 v2', { width: 32 }, normalize, storage, first.id);
    expect(listToolPresets('crc', normalize, storage)).toEqual([updated]);
    expect(listToolPresets('frame', normalize, storage)).toHaveLength(1);
    deleteToolPreset('crc', first.id, storage);
    expect(listToolPresets('crc', normalize, storage)).toEqual([]);
  });

  it('degrades damaged storage and rejects invalid or oversized values', () => {
    const storage = memoryStorage(); storage.setItem('embedkit.light-tool-presets', '{bad');
    expect(listToolPresets('crc', normalize, storage)).toEqual([]);
    expect(() => saveToolPreset('crc', '', { width: 16 }, normalize, storage)).toThrow(/预设名称/);
    expect(() => saveToolPreset('crc', 'bad', { nope: true } as unknown as { width: number }, normalize, storage)).toThrow(/参数无效/);
    const huge = { width: 16, text: 'x'.repeat(40 * 1024) };
    expect(() => saveToolPreset('crc', 'huge', huge, value => value as typeof huge, storage)).toThrow(/32 KiB/);
  });
});

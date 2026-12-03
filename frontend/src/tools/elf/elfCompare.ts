import type { ElfAnalysis, ElfSection, ElfSymbolComparison } from '../../services/elfAgent';

export interface ElfSectionDelta { name: string; status: 'added' | 'removed' | 'changed' | 'unchanged'; baselineSize: number | null; currentSize: number | null; delta: number | null; baselineType: string | null; currentType: string | null; baselineFlags: string | null; currentFlags: string | null }

function namedSections(analysis: ElfAnalysis) {
  const map = new Map<string, ElfSection>(), duplicates = new Set<string>();
  for (const section of analysis.sections.filter(item => item.name)) { if (map.has(section.name)) duplicates.add(section.name); else map.set(section.name, section); }
  return { map, duplicates: [...duplicates].sort() };
}

export function compareElfAnalyses(baseline: ElfAnalysis, current: ElfAnalysis) {
  const identity = (value: ElfAnalysis) => `${value.bits}-bit ${value.byteOrder} ${value.machine} (${value.machineId})`;
  const incompatibilities = [baseline.bits !== current.bits ? 'ELF 位宽不同' : '', baseline.byteOrder !== current.byteOrder ? '字节序不同' : '', baseline.machineId !== current.machineId ? '目标架构不同' : ''].filter(Boolean);
  const left = namedSections(baseline), right = namedSections(current);
  if (left.duplicates.length) incompatibilities.push(`基线存在重名节区：${left.duplicates.join('、')}`);
  if (right.duplicates.length) incompatibilities.push(`当前版本存在重名节区：${right.duplicates.join('、')}`);
  if (incompatibilities.length) return { schema: 'embedkit.elf-section-comparison.v1' as const, version: 1 as const, compatible: false as const, baselineIdentity: identity(baseline), currentIdentity: identity(current), incompatibilities, rows: [] as ElfSectionDelta[], summary: null, boundary: '架构或节区身份不兼容时不计算增量，避免生成不可复核的版本结论。' };
  const rows = [...new Set([...left.map.keys(), ...right.map.keys()])].sort().map(name => {
    const before = left.map.get(name), after = right.map.get(name), delta = before && after ? after.size - before.size : null;
    const status: ElfSectionDelta['status'] = !before ? 'added' : !after ? 'removed' : delta || before.type !== after.type || before.flags !== after.flags ? 'changed' : 'unchanged';
    return { name, status, baselineSize: before?.size ?? null, currentSize: after?.size ?? null, delta, baselineType: before?.type ?? null, currentType: after?.type ?? null, baselineFlags: before?.flags ?? null, currentFlags: after?.flags ?? null };
  });
  const baselineBytes = [...left.map.values()].reduce((sum, item) => sum + item.size, 0), currentBytes = [...right.map.values()].reduce((sum, item) => sum + item.size, 0);
  return { schema: 'embedkit.elf-section-comparison.v1' as const, version: 1 as const, compatible: true as const, baselineIdentity: identity(baseline), currentIdentity: identity(current), incompatibilities: [], rows, summary: { baselineBytes, currentBytes, deltaBytes: currentBytes - baselineBytes, added: rows.filter(item => item.status === 'added').length, removed: rows.filter(item => item.status === 'removed').length, changed: rows.filter(item => item.status === 'changed').length }, boundary: '按唯一节区名称比较文件中的节区大小、类型和标志；总量是节区表大小合计，不等同于 Flash/RAM 占用。symbolPreview 不是完整符号表，因此不用于符号增长结论。' };
}

export function elfSectionComparisonCsv(result: ReturnType<typeof compareElfAnalyses>) {
  const cell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
  return [['section', 'status', 'baseline_size', 'current_size', 'delta', 'baseline_type', 'current_type', 'baseline_flags', 'current_flags'], ...result.rows.map(item => [item.name, item.status, item.baselineSize ?? '', item.currentSize ?? '', item.delta ?? '', item.baselineType ?? '', item.currentType ?? '', item.baselineFlags ?? '', item.currentFlags ?? ''])].map(row => row.map(cell).join(',')).join('\n');
}

export function elfSymbolComparisonCsv(result: ElfSymbolComparison) {
  const cell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
  return [['symbol', 'type', 'binding', 'visibility', 'section', 'status', 'baseline_size', 'current_size', 'delta', 'baseline_address', 'current_address'], ...result.rows.map(item => [item.name, item.type, item.binding, item.visibility, item.sectionName, item.status, item.baselineSize ?? '', item.currentSize ?? '', item.delta ?? '', item.baselineAddress ?? '', item.currentAddress ?? ''])].map(row => row.map(cell).join(',')).join('\n');
}

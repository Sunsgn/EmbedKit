const MAX_RESULT_ROWS = 10000;

function comparableSymbols(analysis) {
  return analysis.symbols.filter(symbol => symbol.name && symbol.sectionIndex !== 0 && ['FUNC', 'OBJECT'].includes(symbol.type));
}

function symbolKey(symbol) {
  return [symbol.name, symbol.type, symbol.binding, symbol.visibility, symbol.sectionName].join('\u0000');
}

function uniqueSymbols(analysis) {
  const grouped = new Map();
  for (const symbol of comparableSymbols(analysis)) {
    const key = symbolKey(symbol), group = grouped.get(key);
    if (group) group.push(symbol); else grouped.set(key, [symbol]);
  }
  const unique = new Map(), ambiguous = [], ambiguousKeys = [];
  for (const [key, group] of grouped) {
    if (group.length === 1) unique.set(key, group[0]);
    else { ambiguousKeys.push(key); ambiguous.push({ name: group[0].name, type: group[0].type, binding: group[0].binding, sectionName: group[0].sectionName, count: group.length }); }
  }
  return { total: comparableSymbols(analysis).length, unique, ambiguous, ambiguousKeys };
}

export function compareElfSymbols(baseline, current) {
  const incompatibilities = [
    baseline.bits !== current.bits ? 'ELF 位宽不同' : '',
    baseline.byteOrder !== current.byteOrder ? '字节序不同' : '',
    baseline.machineId !== current.machineId ? '目标架构不同' : '',
  ].filter(Boolean);
  const identity = value => `${value.bits}-bit ${value.byteOrder} ${value.machine} (${value.machineId})`;
  if (incompatibilities.length) return { schema: 'embedkit.elf-symbol-comparison.v1', version: 1, compatible: false, baselineIdentity: identity(baseline), currentIdentity: identity(current), incompatibilities, rows: [], rowsComplete: true, summary: null, ambiguous: { baseline: [], current: [] }, boundary: '架构不兼容时不生成符号增量。' };

  const left = uniqueSymbols(baseline), right = uniqueSymbols(current);
  const ambiguousKeys = new Set([
    ...left.ambiguousKeys,
    ...right.ambiguousKeys,
  ]);
  const keys = [...new Set([...left.unique.keys(), ...right.unique.keys()])].filter(key => !ambiguousKeys.has(key));
  const allRows = keys.map(key => {
    const before = left.unique.get(key), after = right.unique.get(key);
    const delta = before && after ? after.size - before.size : null;
    const status = !before ? 'added' : !after ? 'removed' : delta !== 0 ? 'changed' : 'unchanged';
    const value = after || before;
    return { name: value.name, type: value.type, binding: value.binding, visibility: value.visibility, sectionName: value.sectionName, status, baselineSize: before?.size ?? null, currentSize: after?.size ?? null, delta, baselineAddress: before?.normalizedAddress ?? null, currentAddress: after?.normalizedAddress ?? null };
  });
  const changedRows = allRows.filter(item => item.status !== 'unchanged').sort((a, b) => Math.abs(b.delta ?? b.currentSize ?? b.baselineSize ?? 0) - Math.abs(a.delta ?? a.currentSize ?? a.baselineSize ?? 0) || a.name.localeCompare(b.name));
  const baselineBytes = [...left.unique.entries()].filter(([key]) => !ambiguousKeys.has(key)).reduce((sum, [, item]) => sum + item.size, 0);
  const currentBytes = [...right.unique.entries()].filter(([key]) => !ambiguousKeys.has(key)).reduce((sum, [, item]) => sum + item.size, 0);
  return {
    schema: 'embedkit.elf-symbol-comparison.v1', version: 1, compatible: true,
    baselineIdentity: identity(baseline), currentIdentity: identity(current), incompatibilities: [],
    rows: changedRows.slice(0, MAX_RESULT_ROWS), rowsComplete: changedRows.length <= MAX_RESULT_ROWS,
    summary: { baselineComparable: left.total, currentComparable: right.total, baselineUnique: left.unique.size, currentUnique: right.unique.size, compared: allRows.filter(item => left.unique.has(symbolKey(item)) && right.unique.has(symbolKey(item))).length, baselineBytes, currentBytes, deltaBytes: currentBytes - baselineBytes, added: changedRows.filter(item => item.status === 'added').length, removed: changedRows.filter(item => item.status === 'removed').length, changed: changedRows.filter(item => item.status === 'changed').length, unchanged: allRows.filter(item => item.status === 'unchanged').length, returnedRows: Math.min(changedRows.length, MAX_RESULT_ROWS), totalChangedRows: changedRows.length },
    ambiguous: { baseline: left.ambiguous.slice(0, 100), current: right.ambiguous.slice(0, 100), baselineCount: left.ambiguous.length, currentCount: right.ambiguous.length },
    boundary: changedRows.length > MAX_RESULT_ROWS ? `比较覆盖完整有界符号表，但差异明细超过 ${MAX_RESULT_ROWS} 项，仅返回最大变化项；不允许导出为完整明细。` : '比较覆盖完整有界符号表中的已定义 FUNC/OBJECT；重复身份符号作为歧义证据排除，符号大小合计不等同于 Flash/RAM 占用。',
  };
}

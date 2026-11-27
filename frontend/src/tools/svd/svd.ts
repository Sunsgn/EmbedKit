export interface SvdField { name: string; description: string; bitOffset: number; bitWidth: number; mask: number }
export interface SvdRegister { id: string; peripheral: string; name: string; description: string; address: number; offset: number; size: number; access: string; resetValue?: number; fields: SvdField[]; derivedFrom?: string }
export interface SvdPeripheral { name: string; description: string; baseAddress: number; registers: SvdRegister[]; derivedFrom?: string }
export interface SvdDevice { name: string; description: string; peripherals: SvdPeripheral[]; registerCount: number; fieldCount: number; warnings: string[] }
export interface SvdAddressLookup { requestedAddress: number; match: 'register' | 'peripheral' | 'unresolved'; confidence: 'high' | 'medium' | 'none'; peripheral: SvdPeripheral | null; register: SvdRegister | null; offset: number | null; note: string }
export interface SvdDumpDiagnostic { line: number; message: string; text: string }
export interface DecodedSvdDumpRow { line: number; address: number; value: number; register: SvdRegister; fields: Array<{ name: string; value: number; mask: number }>; reservedMask: number; reservedValue: number; resetChanged: boolean | null }

const text = (node: Element, selector: string) => node.querySelector(`:scope > ${selector}`)?.textContent?.trim() ?? '';
function numberValue(value: string, fallback?: number) { if (!value) { if (fallback !== undefined) return fallback; throw new Error('缺少数值字段'); } const normalized = value.replaceAll('_', '').replace(/^#/, '0b'); const parsed = Number(normalized); if (!Number.isFinite(parsed) || parsed < 0 || !Number.isInteger(parsed)) throw new Error(`无效数值 ${value}`); return parsed; }
function accessValue(register: Element, peripheral: Element) { return text(register, 'access') || text(peripheral, 'access') || '未声明'; }
function fieldBits(field: Element) {
  const offset = text(field, 'bitOffset'), width = text(field, 'bitWidth'), lsb = text(field, 'lsb'), msb = text(field, 'msb'), range = text(field, 'bitRange').match(/^\[(\d+):(\d+)\]$/);
  if (offset && width) return { bitOffset: numberValue(offset), bitWidth: numberValue(width) };
  if (lsb && msb) { const low = numberValue(lsb), high = numberValue(msb); return { bitOffset: low, bitWidth: high - low + 1 }; }
  if (range) { const high = Number(range[1]), low = Number(range[2]); return { bitOffset: low, bitWidth: high - low + 1 }; }
  throw new Error(`字段 ${text(field, 'name') || '未命名'} 缺少位范围`);
}
function expandIndices(register: Element) { const dim = numberValue(text(register, 'dim'), 1); if (dim > 4096) throw new Error(`寄存器 ${text(register, 'name')} 数组维度超过 4096`); const raw = text(register, 'dimIndex'); if (!raw) return Array.from({ length: dim }, (_, index) => String(index)); const range = raw.match(/^(\d+)-(\d+)$/); if (range) return Array.from({ length: Number(range[2]) - Number(range[1]) + 1 }, (_, index) => String(Number(range[1]) + index)); return raw.split(',').map(item => item.trim()).filter(Boolean); }

const cloneFields = (fields: SvdField[]) => fields.map(field => ({ ...field }));
function parseFields(register: Element, size: number, fallback: SvdField[], warnings: string[], evidenceName: string) {
  const elements = [...register.querySelectorAll(':scope > fields > field')];
  if (!elements.length) return cloneFields(fallback);
  const fields: SvdField[] = [];
  for (const item of elements) {
    const name = text(item, 'name'), reference = item.getAttribute('derivedFrom')?.trim(), inherited = reference ? fallback.find(field => field.name === reference.split('.').at(-1)) : fallback.find(field => field.name === name);
    try {
      const hasBits = Boolean(text(item, 'bitOffset') || text(item, 'lsb') || text(item, 'bitRange'));
      const bits = hasBits ? fieldBits(item) : inherited ? { bitOffset: inherited.bitOffset, bitWidth: inherited.bitWidth } : fieldBits(item);
      if (!name) throw new Error('字段缺少名称');
      if (reference && !inherited) throw new Error(`derivedFrom ${reference} 未解析`);
      if (bits.bitWidth < 1 || bits.bitOffset + bits.bitWidth > size) throw new Error(`字段 ${name} 超出寄存器位宽`);
      const mask = bits.bitWidth >= 32 ? 0xffffffff : (((2 ** bits.bitWidth - 1) * 2 ** bits.bitOffset) >>> 0);
      fields.push({ name, description: text(item, 'description') || inherited?.description || '', ...bits, mask });
    } catch (error) { warnings.push(`${evidenceName}.${name || '未命名字段'}: ${error instanceof Error ? error.message : String(error)}`); }
  }
  return fields;
}

export function parseSvd(source: string): SvdDevice {
  if (source.length > 10 * 1024 * 1024) throw new Error('SVD 文件超过 10 MiB 浏览器解析上限');
  const document = new DOMParser().parseFromString(source, 'application/xml');
  if (document.querySelector('parsererror')) throw new Error('SVD XML 格式错误');
  const device = document.querySelector('device'); if (!device) throw new Error('未找到 CMSIS-SVD device 根节点');
  const warnings: string[] = [], peripherals: SvdPeripheral[] = [], elements = [...device.querySelectorAll(':scope > peripherals > peripheral')];
  const byName = new Map(elements.map(element => [text(element, 'name'), element]).filter(([name]) => Boolean(name)) as Array<[string, Element]>), resolved = new Map<string, SvdPeripheral>(), resolving = new Set<string>();
  const resolvePeripheral = (name: string): SvdPeripheral | null => {
    if (resolved.has(name)) return resolved.get(name)!;
    const peripheral = byName.get(name); if (!peripheral) return null;
    if (resolving.has(name)) { warnings.push(`${name}: derivedFrom 存在循环引用，已跳过`); return null; }
    resolving.add(name);
    const reference = peripheral.getAttribute('derivedFrom')?.trim(), inherited = reference ? resolvePeripheral(reference) : null;
    if (reference && !inherited) { warnings.push(`${name}: derivedFrom ${reference} 未解析，已按本地声明降级`); }
    let baseAddress: number;
    try { baseAddress = text(peripheral, 'baseAddress') ? numberValue(text(peripheral, 'baseAddress')) : inherited?.baseAddress ?? numberValue(''); }
    catch { warnings.push(`${name}: baseAddress 无效，已跳过`); resolving.delete(name); return null; }
    const registers = new Map<string, SvdRegister>();
    for (const register of inherited?.registers ?? []) registers.set(register.name, { ...register, id: `${name}.${register.name}`, peripheral: name, address: baseAddress + register.offset, fields: cloneFields(register.fields) });
    const registerElements = [...peripheral.querySelectorAll(':scope > registers > register')];
    const localByName = new Map(registerElements.map(element => [text(element, 'name'), element]));
    const registerResolving = new Set<string>();
    const parseRegister = (register: Element): SvdRegister[] => {
      const registerName = text(register, 'name'); if (!registerName) { warnings.push(`${name}: 跳过未命名寄存器`); return []; }
      if (registerResolving.has(registerName)) { warnings.push(`${name}.${registerName}: derivedFrom 存在循环引用`); return []; }
      registerResolving.add(registerName);
      try {
        const registerReference = register.getAttribute('derivedFrom')?.trim();
        let fallback: SvdRegister | undefined;
        if (registerReference) {
          const parts = registerReference.split('.');
          if (parts.length > 1) fallback = resolvePeripheral(parts[0])?.registers.find(item => item.name === parts.at(-1));
          else fallback = registers.get(registerReference) ?? (localByName.get(registerReference) && parseRegister(localByName.get(registerReference)!)[0]);
          if (!fallback) throw new Error(`derivedFrom ${registerReference} 未解析`);
        } else fallback = registers.get(registerName);
        const offset = text(register, 'addressOffset') ? numberValue(text(register, 'addressOffset')) : fallback?.offset ?? numberValue('');
        const peripheralSize = text(peripheral, 'size') ? numberValue(text(peripheral, 'size')) : undefined;
        const size = text(register, 'size') ? numberValue(text(register, 'size')) : fallback?.size ?? peripheralSize ?? 32;
        const indices = expandIndices(register), increment = text(register, 'dimIncrement') ? numberValue(text(register, 'dimIncrement')) : 0;
        if (indices.length !== numberValue(text(register, 'dim'), 1)) throw new Error('dimIndex 数量与 dim 不一致');
        const fields = parseFields(register, size, fallback?.fields ?? [], warnings, `${name}.${registerName}`), output: SvdRegister[] = [];
        for (const [arrayIndex, index] of indices.entries()) {
          const expandedName = registerName.includes('%s') ? registerName.replace('%s', index) : indices.length > 1 ? `${registerName}${index}` : registerName, expandedOffset = offset + arrayIndex * increment;
          output.push({ id: `${name}.${expandedName}`, peripheral: name, name: expandedName, description: text(register, 'description') || fallback?.description || '', address: baseAddress + expandedOffset, offset: expandedOffset, size, access: text(register, 'access') || fallback?.access || accessValue(register, peripheral), resetValue: text(register, 'resetValue') ? numberValue(text(register, 'resetValue')) : fallback?.resetValue, fields: cloneFields(fields), derivedFrom: registerReference });
        }
        return output;
      } catch (error) { warnings.push(`${name}.${registerName}: ${error instanceof Error ? error.message : String(error)}`); return []; }
      finally { registerResolving.delete(registerName); }
    };
    for (const registerElement of registerElements) for (const register of parseRegister(registerElement)) registers.set(register.name, register);
    const value = { name, description: text(peripheral, 'description') || inherited?.description || '', baseAddress, registers: [...registers.values()], derivedFrom: reference };
    resolved.set(name, value); resolving.delete(name); return value;
  };
  for (const element of elements) { const name = text(element, 'name'); if (!name) warnings.push('跳过未命名外设'); else { const peripheral = resolvePeripheral(name); if (peripheral) peripherals.push(peripheral); } }
  const registerCount = peripherals.reduce((sum, item) => sum + item.registers.length, 0), fieldCount = peripherals.reduce((sum, item) => sum + item.registers.reduce((total, register) => total + register.fields.length, 0), 0);
  return { name: text(device, 'name') || '未命名设备', description: text(device, 'description'), peripherals, registerCount, fieldCount, warnings };
}

export function searchSvd(device: SvdDevice, query: string, limit = 200) { const keyword = query.trim().toLowerCase(); const all = device.peripherals.flatMap(item => item.registers); if (!keyword) return all.slice(0, limit); return all.filter(item => [item.peripheral, item.name, item.description, ...item.fields.flatMap(field => [field.name, field.description])].some(value => value.toLowerCase().includes(keyword))).slice(0, limit); }

export function lookupSvdAddress(device: SvdDevice, input: string | number): SvdAddressLookup {
  const textValue = typeof input === 'number' ? String(input) : input.trim();
  if (!/^(?:0x[\da-f]+|\d+)$/i.test(textValue)) throw new Error('地址必须是 0x 开头的十六进制或十进制整数');
  const requestedAddress = Number(textValue);
  if (!Number.isSafeInteger(requestedAddress) || requestedAddress < 0 || requestedAddress > 0xffffffff) throw new Error('地址超出 32 位无符号范围');
  for (const peripheral of device.peripherals) {
    const register = peripheral.registers.filter(item => item.address <= requestedAddress && requestedAddress < item.address + Math.max(1, Math.ceil(item.size / 8))).sort((left, right) => left.size - right.size)[0];
    if (register) return { requestedAddress, match: 'register', confidence: 'high', peripheral, register, offset: requestedAddress - register.address, note: '地址落在 CMSIS-SVD 声明的寄存器字节范围内；这只证明地址匹配，不证明故障根因。' };
    if (peripheral.registers.length) {
      const start = Math.min(peripheral.baseAddress, ...peripheral.registers.map(item => item.address));
      const end = Math.max(...peripheral.registers.map(item => item.address + Math.max(1, Math.ceil(item.size / 8))));
      if (start <= requestedAddress && requestedAddress < end) return { requestedAddress, match: 'peripheral', confidence: 'medium', peripheral, register: null, offset: requestedAddress - peripheral.baseAddress, note: '地址位于该外设已声明寄存器的跨度内，但没有命中具体寄存器。' };
    }
  }
  return { requestedAddress, match: 'unresolved', confidence: 'none', peripheral: null, register: null, offset: null, note: 'SVD 中没有覆盖该地址的外设或寄存器。' };
}

function dumpNumber(value: string) { const clean = value.trim().replaceAll('_', ''); if (!/^(?:0x[\da-f]+|[\da-f]{8}|\d+)$/i.test(clean)) return null; const parsed = /^0x/i.test(clean) || /[a-f]/i.test(clean) || /^[\da-f]{8}$/i.test(clean) ? Number.parseInt(clean.replace(/^0x/i, ''), 16) : Number(clean); return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 0xffffffff ? parsed >>> 0 : null; }

export function decodeSvdRegisterDump(device: SvdDevice, source: string, maxRows = 10000) {
  if (new TextEncoder().encode(source).length > 1024 * 1024) throw new Error('寄存器转储超过 1 MiB 上限');
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > 100000) throw new Error('最大转储行数必须是 1 到 100000');
  const rows: DecodedSvdDumpRow[] = [], diagnostics: SvdDumpDiagnostic[] = []; let header: { address: number; value: number } | null = null, truncated = false;
  for (const [index, raw] of source.split(/\r?\n/).entries()) {
    const text = raw.trim(); if (!text || text.startsWith('#') || text.startsWith('//')) continue;
    if (rows.length >= maxRows) { truncated = true; break; }
    const csv = raw.split(',').map(item => item.trim());
    if (!header && csv.length > 1) { const lower = csv.map(item => item.toLowerCase()), addressIndex = lower.findIndex(item => ['address', 'addr', '地址'].includes(item)), valueIndex = lower.findIndex(item => ['value', 'val', '值'].includes(item)); if (addressIndex >= 0 && valueIndex >= 0) { header = { address: addressIndex, value: valueIndex }; continue; } }
    const csvMatch = header && csv[header.address]?.trim() && csv[header.value]?.trim() ? [raw, csv[header.address], csv[header.value]] : null;
    const match = csvMatch ?? text.match(/^\s*((?:0x)?[\da-f_]+)\s*(?:=|:|,|\s)\s*((?:0x)?[\da-f_]+)\s*$/i);
    if (!match) { diagnostics.push({ line: index + 1, message: '无法识别地址和值', text: text.slice(0, 300) }); continue; }
    const address = dumpNumber(match[1]), value = dumpNumber(match[2]);
    if (address === null || value === null) { diagnostics.push({ line: index + 1, message: '地址或值不是 32 位整数', text: text.slice(0, 300) }); continue; }
    const lookup = lookupSvdAddress(device, address);
    if (!lookup.register || lookup.offset !== 0) { diagnostics.push({ line: index + 1, message: lookup.register ? `地址位于 ${lookup.register.id} 内但不是寄存器起始地址` : 'SVD 中未匹配寄存器起始地址', text: text.slice(0, 300) }); continue; }
    const register = lookup.register;
    if (register.size > 32) { diagnostics.push({ line: index + 1, message: `${register.id} 为 ${register.size} 位，当前批量解码仅支持最多 32 位`, text: text.slice(0, 300) }); continue; }
    const fullMask = register.size === 32 ? 0xffffffff : (2 ** register.size - 1) >>> 0;
    if (register.size < 32 && value > fullMask) { diagnostics.push({ line: index + 1, message: `值超出 ${register.size} 位寄存器范围`, text: text.slice(0, 300) }); continue; }
    const knownMask = register.fields.reduce((mask, field) => (mask | field.mask) >>> 0, 0), reservedMask = (fullMask & ~knownMask) >>> 0;
    rows.push({ line: index + 1, address, value, register, fields: register.fields.map(field => ({ name: field.name, value: Math.floor((value & field.mask) / 2 ** field.bitOffset), mask: field.mask })), reservedMask, reservedValue: (value & reservedMask) >>> 0, resetChanged: register.resetValue === undefined ? null : (register.resetValue >>> 0) !== value });
  }
  return { rows, diagnostics, truncated };
}

export function svdDumpCsv(result: ReturnType<typeof decodeSvdRegisterDump>) {
  const cell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
  return ['Line,Address,Value,Peripheral,Register,Access,ResetChanged,ReservedMask,ReservedValue,Fields', ...result.rows.map(row => [row.line, `0x${row.address.toString(16).padStart(8, '0').toUpperCase()}`, `0x${row.value.toString(16).padStart(8, '0').toUpperCase()}`, row.register.peripheral, row.register.name, row.register.access, row.resetChanged, `0x${row.reservedMask.toString(16).padStart(8, '0').toUpperCase()}`, `0x${row.reservedValue.toString(16).padStart(8, '0').toUpperCase()}`, row.fields.map(field => `${field.name}=${field.value}`).join(';')].map(cell).join(','))].join('\r\n');
}

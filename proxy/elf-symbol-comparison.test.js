import test from 'node:test';
import assert from 'node:assert/strict';
import { compareElfSymbols } from './elf-symbol-comparison.js';

const symbol = (name, size, patch = {}) => ({ table: '.symtab', index: 1, name, address: '0x1000', normalizedAddress: '0x1000', size, binding: 'GLOBAL', type: 'FUNC', visibility: 'DEFAULT', sectionIndex: 1, sectionName: '.text', ...patch });
const analysis = (symbols, patch = {}) => ({ bits: 32, byteOrder: 'little', machine: 'Arm', machineId: 40, symbols, ...patch });

test('compares complete eligible symbol sets and reports deterministic deltas', () => {
  const result = compareElfSymbols(analysis([symbol('main', 20), symbol('removed', 5)]), analysis([symbol('main', 28), symbol('added', 7)]));
  assert.equal(result.compatible, true);
  assert.deepEqual(result.summary, { baselineComparable: 2, currentComparable: 2, baselineUnique: 2, currentUnique: 2, compared: 1, baselineBytes: 25, currentBytes: 35, deltaBytes: 10, added: 1, removed: 1, changed: 1, unchanged: 0, returnedRows: 3, totalChangedRows: 3 });
  assert.deepEqual(result.rows.map(item => [item.name, item.status, item.delta]), [['main', 'changed', 8], ['added', 'added', null], ['removed', 'removed', null]]);
});

test('excludes ambiguous identities and refuses incompatible architectures', () => {
  const duplicate = [symbol('handler', 4, { index: 1 }), symbol('handler', 6, { index: 2 })];
  const result = compareElfSymbols(analysis(duplicate), analysis([symbol('handler', 8)]));
  assert.equal(result.summary.compared, 0); assert.equal(result.rows.length, 0); assert.equal(result.ambiguous.baselineCount, 1);
  assert.deepEqual(compareElfSymbols(analysis([]), analysis([], { machineId: 243, machine: 'RISC-V' })).incompatibilities, ['目标架构不同']);
});

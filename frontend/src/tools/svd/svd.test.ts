import { describe, expect, it } from 'vitest';
import { decodeSvdRegisterDump, lookupSvdAddress, parseSvd, searchSvd, svdDumpCsv } from './svd';

const sample = `<device><name>DemoMCU</name><peripherals><peripheral><name>GPIOA</name><baseAddress>0x40020000</baseAddress><access>read-write</access><registers><register><name>MODER</name><description>mode register</description><addressOffset>0x00</addressOffset><size>32</size><resetValue>0xA8000000</resetValue><fields><field><name>MODE0</name><bitOffset>0</bitOffset><bitWidth>2</bitWidth></field><field><name>MODE1</name><bitRange>[3:2]</bitRange></field></fields></register><register><name>AFR%s</name><addressOffset>0x20</addressOffset><dim>2</dim><dimIncrement>4</dimIncrement><dimIndex>L,H</dimIndex></register></registers></peripheral></peripherals></device>`;
describe('CMSIS-SVD tool domain', () => {
  it('parses addresses, fields, masks and register arrays', () => { const result = parseSvd(sample); expect(result).toMatchObject({ name: 'DemoMCU', registerCount: 3, fieldCount: 2 }); expect(result.peripherals[0].registers.map(item => [item.name, item.address])).toEqual([['MODER', 0x40020000], ['AFRL', 0x40020020], ['AFRH', 0x40020024]]); expect(result.peripherals[0].registers[0].fields.map(item => item.mask)).toEqual([3, 12]); });
  it('searches peripheral, register, description and field text', () => { const result = parseSvd(sample); expect(searchSvd(result, 'mode').map(item => item.name)).toEqual(['MODER']); expect(searchSvd(result, 'GPIOA')).toHaveLength(3); });
  it('isolates invalid registers and reports warnings', () => { const result = parseSvd(sample.replace('<addressOffset>0x00</addressOffset>', '<addressOffset>bad</addressOffset>')); expect(result.registerCount).toBe(2); expect(result.warnings[0]).toContain('MODER'); });
  it('resolves derived peripherals, rebases inherited registers, and applies register overrides', () => {
    const result = parseSvd(`<device><name>D</name><peripherals>
      <peripheral><name>TIMER0</name><baseAddress>0x40000000</baseAddress><access>read-write</access><registers><register><name>CTRL</name><addressOffset>0</addressOffset><size>32</size><resetValue>1</resetValue><fields><field><name>EN</name><bitOffset>0</bitOffset><bitWidth>1</bitWidth></field></fields></register></registers></peripheral>
      <peripheral derivedFrom="TIMER0"><name>TIMER1</name><baseAddress>0x40001000</baseAddress></peripheral>
      <peripheral derivedFrom="TIMER0"><name>TIMER2</name><baseAddress>0x40002000</baseAddress><registers><register derivedFrom="CTRL"><name>CONTROL</name><addressOffset>4</addressOffset><access>read-only</access><fields><field derivedFrom="EN"><name>ENABLE</name></field></fields></register></registers></peripheral>
    </peripherals></device>`);
    expect(result).toMatchObject({ registerCount: 4, fieldCount: 4, warnings: [] });
    expect(result.peripherals[1]).toMatchObject({ name: 'TIMER1', derivedFrom: 'TIMER0', registers: [{ id: 'TIMER1.CTRL', address: 0x40001000, resetValue: 1 }] });
    expect(result.peripherals[2].registers.find(item => item.name === 'CONTROL')).toMatchObject({ address: 0x40002004, access: 'read-only', derivedFrom: 'CTRL', fields: [{ name: 'ENABLE', bitOffset: 0, bitWidth: 1 }] });
  });
  it('isolates unresolved and cyclic derivedFrom declarations', () => {
    const result = parseSvd(`<device><name>D</name><peripherals><peripheral derivedFrom="MISSING"><name>A</name><baseAddress>0</baseAddress></peripheral><peripheral derivedFrom="C"><name>B</name><baseAddress>0x10</baseAddress></peripheral><peripheral derivedFrom="B"><name>C</name><baseAddress>0x20</baseAddress></peripheral></peripherals></device>`);
    expect(result.peripherals.find(item => item.name === 'A')).toMatchObject({ registers: [] });
    expect(result.warnings.some(item => item.includes('MISSING 未解析'))).toBe(true);
    expect(result.warnings.some(item => item.includes('循环引用'))).toBe(true);
  });
  it('rejects malformed and non-SVD XML', () => { expect(() => parseSvd('<device>')).toThrow('XML'); expect(() => parseSvd('<root/>')).toThrow('device'); });
});

describe('SVD address lookup', () => {
  it('matches an address to the declared register byte range', () => {
    const device = parseSvd('<device><name>T</name><peripherals><peripheral><name>I2C1</name><baseAddress>0x40005400</baseAddress><registers><register><name>SR1</name><addressOffset>0x10</addressOffset><size>32</size></register></registers></peripheral></peripherals></device>');
    expect(lookupSvdAddress(device, '0x40005411')).toMatchObject({ match: 'register', confidence: 'high', offset: 1, register: { name: 'SR1' } });
    expect(lookupSvdAddress(device, '0x50000000').match).toBe('unresolved');
  });
  it('decodes debugger register dumps with fields, reserved bits and line evidence', () => {
    const device = parseSvd(sample), result = decodeSvdRegisterDump(device, 'address,value\n0x40020000,0x00000005\n0x40020001=1\n0x50000000 2\nbad row');
    expect(result.rows).toMatchObject([{ line: 2, address: 0x40020000, value: 5, fields: [{ name: 'MODE0', value: 1 }, { name: 'MODE1', value: 1 }], reservedValue: 0, resetChanged: true }]);
    expect(result.diagnostics.map(item => [item.line, item.message])).toEqual([
      [3, '地址位于 GPIOA.MODER 内但不是寄存器起始地址'],
      [4, 'SVD 中未匹配寄存器起始地址'],
      [5, '无法识别地址和值'],
    ]);
    expect(svdDumpCsv(result)).toContain('MODE0=1;MODE1=1');
  });
  it('bounds register dump input and result rows', () => {
    const device = parseSvd(sample), result = decodeSvdRegisterDump(device, '40020000 1\n40020000 2', 1);
    expect(result).toMatchObject({ truncated: true });
    expect(result.rows).toHaveLength(1);
    expect(() => decodeSvdRegisterDump(device, 'x'.repeat(1024 * 1024 + 1))).toThrow('1 MiB');
  });
});

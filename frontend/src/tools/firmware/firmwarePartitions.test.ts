import { describe, expect, it } from 'vitest';
import { firmwarePartitionValidationCsv, parseFirmwarePartitionCsv, validateFirmwarePartitions } from './firmwarePartitions';

const table = `name,start_address,end_address,policy
boot,0x08000000,0x08003FFF,allow
reserved,0x08004000,0x08004FFF,deny
app,0x08005000,0x0801FFFF,allow`;

describe('firmware partition constraints', () => {
  it('parses generic partitions and validates fully contained segments', () => {
    const parsed = parseFirmwarePartitionCsv(table);
    const result = validateFirmwarePartitions([
      { name: 'boot.bin', address: 0x08000000, bytes: new Uint8Array(16) },
      { name: 'app.hex', address: 0x08005000, bytes: new Uint8Array(32) },
    ], parsed.partitions);
    expect(result).toMatchObject({ valid: true, partitionCount: 3, segmentCount: 2 });
    expect(result.rows.map((row) => row.status)).toEqual(['valid', 'valid']);
    expect(firmwarePartitionValidationCsv(result)).toContain('"boot.bin"');
  });

  it('distinguishes prohibited, crossing and unassigned segments', () => {
    const partitions = parseFirmwarePartitionCsv(table).partitions;
    const result = validateFirmwarePartitions([
      { name: 'forbidden.bin', address: 0x08004010, bytes: new Uint8Array(2) },
      { name: 'cross.bin', address: 0x0801fff0, bytes: new Uint8Array(0x30) },
      { name: 'outside.bin', address: 0x09000000, bytes: new Uint8Array(2) },
    ], partitions);
    expect(result.valid).toBe(false);
    expect(result.rows.map((row) => row.status)).toEqual(['prohibited', 'crosses-boundary', 'unassigned']);
  });

  it('isolates damaged rows but rejects ambiguous overlapping partitions', () => {
    const parsed = parseFirmwarePartitionCsv(`name,start_address,end_address,policy
boot,0,255,allow
bad,NO,10,allow`);
    expect(parsed.partitions).toHaveLength(1);
    expect(parsed.diagnostics).toEqual([{ sourceLine: 3, message: expect.stringContaining('起始地址') }]);
    expect(() => parseFirmwarePartitionCsv('name,start_address,end_address,policy\na,0,10,allow\nb,10,20,deny')).toThrow('地址重叠');
  });
});

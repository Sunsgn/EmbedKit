import { describe, expect, it } from 'vitest';
import { buildCustomFrame, frameStreamCsv, frameStreamMarkdown, normalizeFrameTemplate, parseCustomFrame, parseFrameStream, type FrameTemplate } from './frame';

const template: FrameTemplate = { header: 'AA 55', commandBytes: 1, includeLength: true, checksum: 'sum8' };
describe('custom protocol frame domain', () => {
  it('builds and parses a field-oriented frame', () => {
    const built = buildCustomFrame(template, 0x10, '01 02');
    expect(built.hex).toBe('AA 55 03 10 01 02 15');
    expect(parseCustomFrame(template, built.hex)).toMatchObject({ command: 0x10, payload: Uint8Array.from([1, 2]) });
    expect(built.fields.map(item => item.offset)).toEqual([0, 2, 3, 4, 6]);
  });
  it('supports XOR8, CRC16-Modbus and no checksum', () => {
    expect(buildCustomFrame({ ...template, checksum: 'xor8' }, 1, '').hex).toBe('AA 55 01 01 FF');
    expect(parseCustomFrame({ ...template, checksum: 'crc16-modbus' }, buildCustomFrame({ ...template, checksum: 'crc16-modbus' }, 2, '03').hex).payload).toEqual(Uint8Array.of(3));
    expect(buildCustomFrame({ ...template, includeLength: false, checksum: 'none' }, 1, '').hex).toBe('AA 55 01');
  });
  it('builds and verifies checksums over explicitly selected byte ranges', () => {
    const body = { ...template, checksumCoverage: 'body' as const };
    const payload = { ...template, checksumCoverage: 'payload' as const };
    expect(buildCustomFrame(body, 0x10, '01 02').hex).toBe('AA 55 03 10 01 02 13');
    expect(buildCustomFrame(payload, 0x10, '01 02').hex).toBe('AA 55 03 10 01 02 03');
    expect(parseCustomFrame(body, 'AA 55 03 10 01 02 13').payload).toEqual(Uint8Array.of(1, 2));
    expect(parseCustomFrame(payload, 'AA 55 03 10 01 02 03').payload).toEqual(Uint8Array.of(1, 2));
    expect(() => parseCustomFrame(template, 'AA 55 03 10 01 02 03')).toThrow('校验错误');
  });
  it('supports two-byte big- and little-endian body lengths', () => {
    const big = { ...template, lengthBytes: 2 as const, checksum: 'none' as const };
    const little = { ...big, lengthEndian: 'little' as const };
    expect(buildCustomFrame(big, 0x10, '01 02').hex).toBe('AA 55 00 03 10 01 02');
    expect(buildCustomFrame(little, 0x10, '01 02').hex).toBe('AA 55 03 00 10 01 02');
    expect(parseCustomFrame(big, 'AA 55 00 03 10 01 02').payload).toEqual(Uint8Array.of(1, 2));
    expect(parseCustomFrame(little, 'AA 55 03 00 10 01 02').payload).toEqual(Uint8Array.of(1, 2));
    expect(parseFrameStream(little, 'AA 55 02 00 10 01 AA 55 02 00 11 02').frames).toHaveLength(2);
  });
  it('enforces the selected length-field capacity', () => {
    const payload = Array.from({ length: 255 }, () => '00').join(' ');
    expect(() => buildCustomFrame(template, 0x10, payload)).toThrow('1 字节长度字段不能表示超过 255 字节');
    expect(buildCustomFrame({ ...template, lengthBytes: 2, checksum: 'none' }, 0x10, payload).payload).toHaveLength(255);
  });
  it('escapes reserved bytes after the header and parses their logical frame', () => {
    const escaped = { ...template, checksum: 'none' as const, escape: { escapeByte: 0x7d, xorMask: 0x20, reservedBytes: [0xaa, 0x55, 0x7d] } };
    const built = buildCustomFrame(escaped, 0x10, 'AA 7D 55 01');
    expect(built.hex).toBe('AA 55 05 10 7D 8A 7D 5D 7D 75 01');
    expect(built.logicalHex).toBe('AA 55 05 10 AA 7D 55 01');
    expect(parseCustomFrame(escaped, built.hex).payload).toEqual(Uint8Array.of(0xaa, 0x7d, 0x55, 1));
    const second = buildCustomFrame(escaped, 0x11, 'AA').hex;
    expect(parseFrameStream(escaped, `00 ${built.hex} ${second}`).frames.map(frame => frame.result?.command)).toEqual([0x10, 0x11]);
    expect(() => parseCustomFrame(escaped, 'AA 55 02 10 AA')).toThrow('保留字节未转义');
  });
  it('preserves an incomplete escape sequence as a trailing stream fragment', () => {
    const escaped = { ...template, checksum: 'none' as const, escape: { escapeByte: 0x7d, xorMask: 0x20, reservedBytes: [0x7d] } };
    const result = parseFrameStream(escaped, 'AA 55 02 10 7D');
    expect(result.frames).toHaveLength(0);
    expect(result.trailing).toEqual(Uint8Array.of(0xaa, 0x55, 2, 0x10, 0x7d));
  });
  it('locates header, length and checksum failures by byte offset', () => {
    expect(() => parseCustomFrame(template, 'AB 55 03 10 01 02 15')).toThrow('字节偏移 0');
    expect(() => parseCustomFrame(template, 'AA 55 04 10 01 02 16')).toThrow('字节偏移 2');
    expect(() => parseCustomFrame(template, 'AA 55 03 10 01 02 00')).toThrow('字节偏移 6');
  });
  it('splits noisy concatenated logs and preserves an incomplete tail', () => {
    const first = buildCustomFrame(template, 0x10, '01 02').hex, second = buildCustomFrame(template, 0x11, '03').hex;
    const result = parseFrameStream(template, `00 FF ${first} 99 ${second} AA 55 03 10`);
    expect(result.frames.map(item => item.result?.command)).toEqual([0x10, 0x11]);
    expect(result.noiseBytes).toBe(3);
    expect(Array.from(result.trailing)).toEqual([0xaa, 0x55, 0x03, 0x10]);
    expect(result.frames.map(item => item.offset)).toEqual([2, 10]);
  });
  it('isolates a bad frame and continues with the next complete frame', () => {
    const valid = buildCustomFrame(template, 0x12, '04').hex;
    const result = parseFrameStream(template, `AA 55 02 10 01 00 ${valid}`);
    expect(result.frames[0].error).toContain('校验错误');
    expect(result.frames[1].result?.command).toBe(0x12);
  });
  it('requires a fixed payload length when stream frames have no length field', () => {
    const fixed = { ...template, includeLength: false, checksum: 'none' as const, fixedPayloadLength: 2 };
    expect(parseFrameStream(fixed, 'AA 55 01 10 11 AA 55 02 20 21').frames).toHaveLength(2);
    expect(() => parseFrameStream({ ...fixed, fixedPayloadLength: undefined }, 'AA 55 01')).toThrow(/固定负载长度/);
  });
  it('normalizes reusable templates and exports auditable reports', () => {
    expect(normalizeFrameTemplate(template)).toEqual(template);
    expect(normalizeFrameTemplate({ ...template, checksumCoverage: 'frame' })).toEqual(template);
    expect(normalizeFrameTemplate({ ...template, checksumCoverage: 'payload' })).toEqual({ ...template, checksumCoverage: 'payload' });
    expect(normalizeFrameTemplate({ ...template, lengthBytes: 2, lengthEndian: 'little' })).toEqual({ ...template, lengthBytes: 2, lengthEndian: 'little' });
    expect(normalizeFrameTemplate({ ...template, escape: { escapeByte: 0x7d, xorMask: 0x20, reservedBytes: [0xaa, 0x7d, 0xaa] } })).toEqual({ ...template, escape: { escapeByte: 0x7d, xorMask: 0x20, reservedBytes: [0x7d, 0xaa] } });
    expect(normalizeFrameTemplate({ ...template, checksumCoverage: 'unknown' })).toBeNull();
    expect(normalizeFrameTemplate({ ...template, header: 'not-hex' })).toBeNull();
    const result = parseFrameStream(template, buildCustomFrame(template, 0x10, '01').hex);
    expect(frameStreamCsv(result)).toContain('"16"');
    expect(frameStreamMarkdown(result, template)).toContain('- 识别帧：1');
    expect(frameStreamMarkdown(result, template)).toContain('覆盖帧头至负载');
  });
});

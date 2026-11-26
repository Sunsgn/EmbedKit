import { describe, expect, it } from 'vitest';
import { parsePlainTextLog } from './communicationLog';
import { communicationLogToCsv, communicationLogToHex, communicationLogToMarkdown } from './communicationLogExport';

describe('communication log exports', () => {
  const result = parsePlainTextLog('[12:00] [RX] AA BB\n[12:01] [TX] =danger');

  it('exports normalized CSV with source evidence and spreadsheet protection', () => {
    const csv = communicationLogToCsv(result);
    expect(csv).toContain('RawEvidence');
    expect(csv).toContain('[12:00] [RX] AA BB');
    expect(csv).toContain("'=danger");
  });

  it('exports an auditable Markdown report', () => {
    const markdown = communicationLogToMarkdown(result);
    expect(markdown).toContain('## 原始位置证据');
    expect(markdown).toContain('RX/TX/未知：1 / 1 / 0');
  });

  it('exports continuous or per-line HEX and rejects absent bytes', () => {
    expect(communicationLogToHex(result, 'continuous')).toBe('AABB');
    expect(communicationLogToHex(parsePlainTextLog('RX: AA BB\nTX: CC'), 'per-line')).toBe('AA BB\nCC');
    expect(() => communicationLogToHex(parsePlainTextLog('plain text'), 'continuous')).toThrow('没有可导出');
  });
});

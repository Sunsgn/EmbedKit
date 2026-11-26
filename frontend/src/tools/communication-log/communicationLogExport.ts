import type { CommunicationLogParseResult } from './communicationLog';

export const COMMUNICATION_LOG_MAX_EXPORT_CHARS = 16 * 1024 * 1024;

function bounded(value: string) {
  if (value.length > COMMUNICATION_LOG_MAX_EXPORT_CHARS) throw new Error('导出内容超过 16 MiB 上限，请先筛选或拆分日志');
  return value;
}

const spreadsheetSafe = (value: string) => /^[=+\-@]/.test(value) ? `'${value}` : value;
const csvCell = (value: unknown) => `"${spreadsheetSafe(String(value ?? '')).replaceAll('"', '""')}"`;

export function communicationLogToCsv(result: CommunicationLogParseResult) {
  const rows = result.records.map(record => [
    record.sourceLine, record.timestamp, record.direction, record.channel, record.peer,
    record.hex, record.text, record.byteLength, record.status,
    record.diagnostics.map(item => `${item.code}: ${item.message}`).join('; '), record.rawText,
  ]);
  return bounded(`\uFEFF${[
    ['SourceLine', 'Timestamp', 'Direction', 'Channel', 'Peer', 'Hex', 'Text', 'ByteLength', 'Status', 'Diagnostics', 'RawEvidence'],
    ...rows,
  ].map(row => row.map(csvCell).join(',')).join('\r\n')}`);
}

export function communicationLogToMarkdown(result: CommunicationLogParseResult) {
  const { summary, source } = result;
  const diagnostics = result.diagnostics.length
    ? result.diagnostics.map(item => `- 行 ${item.sourceLine ?? '—'} · ${item.code}: ${item.message}`).join('\n')
    : '- 无';
  const evidence = result.records.map(record => `| ${record.sourceLine} | ${record.timestamp ?? '—'} | ${record.direction} | ${record.status} | \`${(record.hex ?? record.text ?? '').replaceAll('|', '\\|')}\` | \`${record.rawText.replaceAll('|', '\\|')}\` |`).join('\n');
  return bounded(`# 通信日志解析报告

- 来源：${source.name}
- 导入时间：${source.importedAt}
- 格式/适配器：${source.format} / ${result.adapterId} v${result.adapterVersion}
- 总行数：${summary.totalLines}
- 有效/无效：${summary.validRecords} / ${summary.invalidRecords}
- RX/TX/未知：${summary.rxRecords} / ${summary.txRecords} / ${summary.unknownDirectionRecords}
- 提取字节：${summary.extractedBytes}

## 诊断

${diagnostics}

## 原始位置证据

| 行 | 时间 | 方向 | 状态 | 数据 | 原文 |
|---:|---|---|---|---|---|
${evidence}
`);
}

export function communicationLogToHex(result: CommunicationLogParseResult, mode: 'continuous' | 'per-line') {
  const records = result.records.filter(record => record.status !== 'invalid' && record.hex);
  if (!records.length) throw new Error('当前结果没有可导出的有效 HEX 字节');
  const content = mode === 'continuous'
    ? records.map(record => record.hex!.replaceAll(' ', '')).join('')
    : records.map(record => record.hex).join('\n');
  return bounded(content);
}

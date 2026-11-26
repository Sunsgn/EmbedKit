import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CommunicationLogTool from './CommunicationLogTool';
import { readCommunicationLogHandoff } from '../../services/communicationLogHandoff';
import { createCommunicationCapture, writePendingCommunicationCapture } from '../../services/communicationCapture';
import * as serialAgent from '../../services/serialAgent';
import * as networkAgent from '../../services/networkAgent';
import * as boundSender from '../../services/boundSessionSender';

describe('CommunicationLogTool', () => {
  afterEach(() => vi.restoreAllMocks());
  it('parses pasted logs independently and retains source evidence', async () => {
    render(<CommunicationLogTool />);
    fireEvent.change(screen.getByLabelText('通信日志原文'), { target: { value: '[12:00:01] [RX] 01 02\n[12:00:02] [TX] hello' } });
    expect(screen.getByText(/候选格式/)).toBeVisible(); fireEvent.click(screen.getByRole('button', { name: '解析日志' }));
    expect(await screen.findByText('01 02')).toBeVisible(); expect(screen.getByText('[12:00:01] [RX] 01 02')).toBeVisible(); expect(screen.getByText(/已完成 · 适配器/)).toBeVisible();
  });
  it('parses configured CSV columns without requiring an Agent', async () => {
    render(<CommunicationLogTool />); fireEvent.click(screen.getByRole('button', { name: 'CSV' }));
    fireEvent.change(screen.getByLabelText('通信日志原文'), { target: { value: 'time,direction,data\n12:00,RX,AA BB' } }); fireEvent.click(screen.getByRole('button', { name: '解析日志' }));
    expect(await screen.findByText('AA BB')).toBeVisible(); expect(screen.getByText('12:00')).toBeVisible();
  });
  it('rejects an oversized file before reading its body', async () => {
    render(<CommunicationLogTool />); const file = new File(['x'], 'large.log', { type: 'text/plain' }), arrayBuffer = vi.spyOn(file, 'arrayBuffer'); Object.defineProperty(file, 'size', { value: 16 * 1024 * 1024 + 1 });
    fireEvent.change(screen.getByLabelText('导入通信日志'), { target: { files: [file] } }); await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('未读取文件内容')); expect(arrayBuffer).not.toHaveBeenCalled();
  });
  it('persists parser settings without persisting the log body', () => {
    render(<CommunicationLogTool />);
    fireEvent.change(screen.getByLabelText('通信日志原文'), { target: { value: 'PRIVATE-DEVICE-LOG-123' } });
    fireEvent.change(screen.getByLabelText('配置名称'), { target: { value: '设备 CSV' } });
    fireEvent.click(screen.getByRole('button', { name: '只保存配置' }));
    const stored = localStorage.getItem('embedkit.light-tool-presets') ?? '';
    expect(stored).toContain('设备 CSV');
    expect(stored).not.toContain('PRIVATE-DEVICE-LOG-123');
  });
  it('combines filters and makes exports follow the visible result set', async () => {
    render(<CommunicationLogTool />);
    fireEvent.change(screen.getByLabelText('通信日志原文'), { target: { value: 'RX: AA BB\nTX: CC DD' } });
    fireEvent.click(screen.getByRole('button', { name: '解析日志' }));
    expect(await screen.findByText('当前匹配 2 / 2 条；导出仅包含当前筛选结果')).toBeVisible();
    fireEvent.change(screen.getByLabelText('筛选方向'), { target: { value: 'tx' } });
    expect(screen.getByText('当前匹配 1 / 2 条；导出仅包含当前筛选结果')).toBeVisible();
    expect(screen.getByText('CC DD')).toBeVisible();
    expect(screen.queryByText('AA BB')).not.toBeInTheDocument();
  });
  it('hands only explicitly selected HEX records to the frame tool with evidence', async () => {
    render(<CommunicationLogTool />);
    fireEvent.change(screen.getByLabelText('通信日志原文'), { target: { value: 'RX: AA BB\nTX: CC DD' } }); fireEvent.click(screen.getByRole('button', { name: '解析日志' }));
    await screen.findByText('当前匹配 2 / 2 条；导出仅包含当前筛选结果');
    fireEvent.click(screen.getByLabelText('选择来源行 2')); fireEvent.click(screen.getByRole('button', { name: '发送选中项到协议帧（1）' }));
    expect(readCommunicationLogHandoff()).toMatchObject({ byteLength: 2, records: [{ sourceLine: 2, direction: 'tx', hex: 'CC DD' }] });
  });
  it('adapts an existing bounded communication capture without requiring file export', () => {
    writePendingCommunicationCapture(createCommunicationCapture({ transport: 'serial', sessionId: 's1', endpoint: 'COM7', events: [{ timestamp: '2026-01-01T00:00:00Z', direction: 'rx', hex: 'AA BB' }] }));
    render(<CommunicationLogTool />); fireEvent.click(screen.getByRole('button', { name: '导入待处理通信捕获（1 条）' }));
    expect(screen.getByText(/通信捕获适配器已完成/)).toBeVisible(); expect(screen.getAllByText('AA BB')).toHaveLength(2); expect(sessionStorage.getItem('embedkit.communication-capture.pending')).toBeNull();
  });
  it('compares a baseline with bounded deterministic evidence', async () => {
    render(<CommunicationLogTool />); fireEvent.change(screen.getByLabelText('通信日志原文'), { target: { value: 'RX: AA\nTX: CC' } }); fireEvent.click(screen.getByRole('button', { name: '解析日志' })); await screen.findByText('当前匹配 2 / 2 条；导出仅包含当前筛选结果');
    const baseline = new File(['RX: AA\nTX: BB'], 'baseline.log', { type: 'text/plain' }); fireEvent.change(screen.getByLabelText('导入通信日志基线'), { target: { files: [baseline] } });
    expect(await screen.findByText(/基线 baseline\.log · 可信度 high · 位置差异 1 项/)).toBeVisible(); expect(screen.getByText(/TX · CC/)).toBeVisible(); expect(screen.getByText(/TX · BB/)).toBeVisible();
  });
  it('replays selected TX HEX only after target selection and explicit confirmation', async () => {
    vi.spyOn(serialAgent, 'listSerialSessions').mockResolvedValue([{ id: 'serial-1', path: 'COM7', baudRate: 115200, state: 'connected' }] as never);
    vi.spyOn(networkAgent, 'listNetworkSessions').mockResolvedValue([]);
    const send = vi.spyOn(boundSender, 'sendBoundSessionData').mockResolvedValue({ transport: 'serial', sessionId: 'serial-1', encoding: 'hex', byteLength: 2, sent: 2 });
    render(<CommunicationLogTool />); fireEvent.change(screen.getByLabelText('通信日志原文'), { target: { value: 'TX: AA BB' } }); fireEvent.click(screen.getByRole('button', { name: '解析日志' })); await screen.findByText('当前匹配 1 / 1 条；导出仅包含当前筛选结果');
    fireEvent.click(screen.getByLabelText('选择来源行 1')); fireEvent.click(screen.getByRole('button', { name: '刷新会话' })); await screen.findByText(/发现 1 个可用/);
    fireEvent.change(screen.getByLabelText('重放目标会话'), { target: { value: 'serial:serial-1' } }); fireEvent.click(screen.getByLabelText('确认通信重放风险')); fireEvent.click(screen.getByRole('button', { name: '执行重放' }));
    expect(await screen.findByText('重放完成：1 次发送 / 2 B')).toBeVisible(); expect(send).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'serial-1', data: 'AA BB', encoding: 'hex' }), expect.any(Object)); expect(screen.getByRole('button', { name: '导出重放证据' })).toBeEnabled();
  });
});

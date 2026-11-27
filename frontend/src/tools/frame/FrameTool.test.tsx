import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import FrameTool from './FrameTool';
import { createCommunicationCapture, writePendingCommunicationCapture } from '../../services/communicationCapture';
import { createCommunicationLogHandoff, writeCommunicationLogHandoff } from '../../services/communicationLogHandoff';
import * as browserDownload from '../../services/browserDownload';

describe('FrameTool stream workflow', () => {
  beforeEach(() => { vi.restoreAllMocks(); localStorage.clear(); sessionStorage.clear(); });
  it('splits a noisy log and exposes incomplete trailing bytes', () => {
    render(<FrameTool />);
    fireEvent.click(screen.getByRole('button', { name: '连续日志拆包' }));
    fireEvent.change(screen.getByLabelText('连续字节流 HEX'), { target: { value: '00 FF AA 55 03 10 01 02 15 99 AA 55 02 11 03 15 AA 55 03 10' } });

    expect(screen.getByText('识别 2 帧')).toBeVisible();
    expect(screen.getByText('噪声 3 B')).toBeVisible();
    expect(screen.getByText('未完整尾部 4 B')).toBeVisible();
    expect(screen.getByRole('button', { name: '导出 CSV' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Markdown 分析报告' })).toBeEnabled();
  });

  it('saves a manual frame template without requiring a protocol document', () => {
    render(<FrameTool />);
    fireEvent.change(screen.getByLabelText('帧模板名称'), { target: { value: '设备调试帧' } });
    fireEvent.click(screen.getByRole('button', { name: '保存帧模板' }));
    expect(screen.getByText('已保存帧模板“设备调试帧”')).toBeVisible();
    expect(screen.getByLabelText('已保存帧模板')).toHaveTextContent('设备调试帧');
  });

  it('applies and restores an explicit checksum coverage range', () => {
    render(<FrameTool />);
    fireEvent.change(screen.getByLabelText('校验覆盖范围'), { target: { value: 'payload' } });
    expect(screen.getByText('AA 55 03 10 01 02 03')).toBeVisible();
    fireEvent.change(screen.getByLabelText('帧模板名称'), { target: { value: '仅负载校验' } });
    fireEvent.click(screen.getByRole('button', { name: '保存帧模板' }));
    fireEvent.change(screen.getByLabelText('校验覆盖范围'), { target: { value: 'frame' } });
    const presets = screen.getByLabelText('已保存帧模板') as HTMLSelectElement;
    const saved = Array.from(presets.options).find(option => option.textContent === '仅负载校验');
    fireEvent.change(presets, { target: { value: saved?.value } });
    expect(screen.getByLabelText('校验覆盖范围')).toHaveValue('payload');
    expect(screen.getByText('AA 55 03 10 01 02 03')).toBeVisible();
  });

  it('requires fixed payload length only for lengthless stream protocols', () => {
    render(<FrameTool />);
    fireEvent.change(screen.getByLabelText('长度字段宽度'), { target: { value: '0' } });
    expect(screen.getByLabelText('固定负载长度')).toBeVisible();
    fireEvent.change(screen.getByLabelText('固定负载长度'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: '连续日志拆包' }));
    fireEvent.change(screen.getByLabelText('连续字节流 HEX'), { target: { value: 'AA 55 01 10 11 21 AA 55 02 20 21 42' } });
    expect(screen.getByText('识别 2 帧')).toBeVisible();
  });

  it('builds two-byte little-endian length fields and explains their meaning', () => {
    render(<FrameTool />);
    fireEvent.change(screen.getByLabelText('长度字段宽度'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('长度字节序'), { target: { value: 'little' } });
    expect(screen.getByText('AA 55 03 00 10 01 02 15')).toBeVisible();
    expect(screen.getByText(/长度值固定表示“命令 \+ 负载”/)).toBeVisible();
  });

  it('configures byte stuffing and exposes the escaped wire frame', () => {
    render(<FrameTool />);
    fireEvent.click(screen.getByLabelText('启用字节转义'));
    fireEvent.change(screen.getByLabelText('负载 HEX'), { target: { value: 'AA 7D' } });
    expect(screen.getByText('AA 55 03 10 7D 8A 7D 5D 39')).toBeVisible();
    expect(screen.getByText(/长度和校验均基于转义前逻辑帧/)).toBeVisible();
    fireEvent.change(screen.getByLabelText('帧模板名称'), { target: { value: '带转义模板' } });
    fireEvent.click(screen.getByRole('button', { name: '保存帧模板' }));
    fireEvent.click(screen.getByLabelText('启用字节转义'));
    const presets = screen.getByLabelText('已保存帧模板') as HTMLSelectElement;
    const saved = Array.from(presets.options).find(option => option.textContent === '带转义模板');
    fireEvent.change(presets, { target: { value: saved?.value } });
    expect(screen.getByLabelText('启用字节转义')).toBeChecked();
    expect(screen.getByLabelText('转义保留字节')).toHaveValue('7D AA 55');
  });

  it('extracts evidence from pasted protocol text and requires confirmation before saving', () => {
    render(<FrameTool />);
    fireEvent.change(screen.getByLabelText('协议资料原文'), { target: { value: '# 温控协议\n帧头：5A A5\n命令码宽度：2 字节\n长度字段：1 字节\n校验：CRC16-Modbus' } });
    fireEvent.click(screen.getByRole('button', { name: '提取候选结构' }));

    expect(screen.getByDisplayValue('5A A5')).toBeVisible();
    expect(screen.getByText('第 2 行')).toBeVisible();
    const save = screen.getByRole('button', { name: '确认并保存协议模型' });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByText(/我已对照原始协议确认/));
    expect(save).toBeEnabled();
    fireEvent.click(save);
    expect(screen.getByText(/^已保存协议“/)).toBeVisible();
  });

  it('reports a damaged PDF instead of pretending extraction succeeded', async () => {
    render(<FrameTool />);
    const file = new File(['%PDF'], 'protocol.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText('导入协议资料'), { target: { files: [file] } });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/PDF 读取失败/));
  }, 20_000);

  it('loads a versioned RX capture into continuous stream analysis', async () => {
    writePendingCommunicationCapture(createCommunicationCapture({ transport: 'tcp', sessionId: 'network-1', endpoint: 'TCP Client · 127.0.0.1:9000', events: [
      { timestamp: '2026-10-15T01:00:00Z', direction: 'rx', hex: 'AA 55 03 10 01 02 15' },
    ] }));
    render(<FrameTool />);

    await waitFor(() => expect(screen.getByText(/已接收真实通信数据/)).toBeVisible());
    expect(screen.getByLabelText('连续字节流 HEX')).toHaveValue('AA 55 03 10 01 02 15');
    expect(screen.getByText('识别 1 帧')).toBeVisible();
    expect(screen.getByText(/通信来源会写入 JSON 分析证据/)).toBeVisible();
  });
  it('loads a bounded communication-log handoff with direction and source evidence', async () => {
    writeCommunicationLogHandoff(createCommunicationLogHandoff({ sourceId: 'log-1', sourceName: 'device.csv', records: [
      { sourceLine: 4, direction: 'tx', hex: 'AA 55 03 10 01 02 15' },
    ] }));
    render(<FrameTool />);
    expect(await screen.findByText(/已接收通信日志筛选证据/)).toBeVisible();
    expect(screen.getByText(/保留来源行号和 RX\/TX\/未知方向/)).toBeVisible();
    expect(screen.getByLabelText('连续字节流 HEX')).toHaveValue('AA 55 03 10 01 02 15');
    expect(screen.getByText('识别 1 帧')).toBeVisible();
  });
  it('includes communication-log source lines and directions in JSON analysis evidence', async () => {
    const download = vi.spyOn(browserDownload, 'downloadBrowserText').mockReturnValue({ fileName: 'report.json' });
    writeCommunicationLogHandoff(createCommunicationLogHandoff({ sourceId: 'log-1', sourceName: 'device.csv', records: [{ sourceLine: 9, direction: 'tx', hex: 'AA 55 03 10 01 02 15' }] }));
    render(<FrameTool />); await screen.findByText('识别 1 帧'); fireEvent.click(screen.getByRole('button', { name: 'JSON 证据' }));
    const report = JSON.parse(String(download.mock.calls.at(-1)?.[0]));
    expect(report.communicationLog).toMatchObject({ sourceId: 'log-1', sourceName: 'device.csv', records: [{ sourceLine: 9, direction: 'tx' }] });
  });

  it('extracts and deterministically decodes payload field tables', () => {
    render(<FrameTool />);
    const source = '帧头：AA 55\n长度字段：1 字节\n命令码宽度：1 字节\n校验：SUM8\n字段,偏移,长度,类型,字节序,倍率,单位,枚举\n温度,0,2,int16,小端,0.1,℃,\n状态,2,1,u8,大端,1,,0=关闭;1=开启';
    fireEvent.change(screen.getByLabelText('协议资料原文'), { target: { value: source } });
    fireEvent.click(screen.getByRole('button', { name: '提取候选结构' }));
    expect(screen.getByText('温度')).toBeVisible();
    expect(screen.getByText('状态')).toBeVisible();
    fireEvent.change(screen.getByLabelText('待解析帧 HEX'), { target: { value: 'AA 55 04 10 9C FF 01 AF' } });
    expect(screen.getByText('-10 ℃（9C FF）')).toBeVisible();
    expect(screen.getByText('开启（01）')).toBeVisible();
  });

  it('decodes mutually exclusive conditional payload layouts', () => {
    render(<FrameTool />);
    const source = '帧头：AA 55\n长度字段：1 字节\n命令码宽度：1 字节\n校验：SUM8\n字段,偏移,长度,类型,条件\n模式,0,1,u8,\n短值,1,1,u8,模式=1\n长值,1,2,uint16,模式=2';
    fireEvent.change(screen.getByLabelText('协议资料原文'), { target: { value: source } });
    fireEvent.click(screen.getByRole('button', { name: '提取候选结构' }));
    fireEvent.change(screen.getByLabelText('待解析帧 HEX'), { target: { value: 'AA 55 03 10 01 2A 3D' } });
    expect(screen.getByText('42（2A）')).toBeVisible();
    expect(screen.getByText('条件不满足（）')).toBeVisible();
  });

  it('recognizes and presents the protocol framework instead of only extracting file text', () => {
    render(<FrameTool />);
    const source = 'Modbus RTU 使用 RS485 串口，采用主从请求响应方式\n帧头：AA 55\n长度字段：1 字节\n命令码宽度：1 字节\n校验：CRC16-Modbus\n帧字段,偏移,长度\n帧头,0,2\n地址,2,1\n长度,3,1\n命令码,4,1\n数据,5,可变\nCRC,可变,2\n命令码,命令名称,方向\n0x10,读取温度,请求\n0x90,读取温度响应,响应';
    fireEvent.change(screen.getByLabelText('协议资料原文'), { target: { value: source } });
    fireEvent.click(screen.getByRole('button', { name: '提取候选结构' }));
    const framework = screen.getByRole('region', { name: '协议框架识别结果' });
    expect(framework).toHaveTextContent('协议族：Modbus RTU');
    expect(framework).toHaveTextContent('传输：UART、RS-485');
    expect(framework).toHaveTextContent('交互：请求/响应、主从');
    expect(framework).toHaveTextContent('命令 / 消息目录（2）');
    expect(framework).toHaveTextContent('读取温度响应');
  });
});

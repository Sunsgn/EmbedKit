import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import DebugRoutingTool from './DebugRoutingTool';

beforeEach(() => localStorage.clear());

describe('AI debug routing workspace', () => {
  it('creates a real exportable task while keeping execution outside EmbedKit', () => {
    render(<DebugRoutingTool />);
    expect(screen.getByText(/不安装、启动或调用 McuBuddy/)).toBeVisible();
    fireEvent.change(screen.getByLabelText('预期行为'), { target: { value: '每秒发送心跳' } });
    fireEvent.change(screen.getByLabelText('实际行为'), { target: { value: '二十分钟后停止' } });
    fireEvent.change(screen.getByLabelText('本机证据路径'), { target: { value: 'D:\\logs\\run.raw' } });
    fireEvent.click(screen.getByRole('button', { name: '生成并保存任务' }));
    expect(screen.getByRole('status')).toHaveTextContent('路径只作为文本引用');
    expect(screen.getByRole('button', { name: '导出任务 JSON' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '导出 AI 指令' })).toBeEnabled();
    expect(localStorage.getItem('embedkit.debug-routing.history.v1')).toContain('runtime.log-first');
  });

  it('selects probe evidence without enabling persistent writes', () => {
    render(<DebugRoutingTool />);
    fireEvent.click(screen.getByRole('button', { name: /无日志 \/ 故障探针取证/ }));
    expect(screen.getByLabelText('允许连接探针')).toBeChecked();
    expect(screen.getByLabelText('允许暂停目标')).toBeChecked();
    expect(screen.getByText(/始终禁止写内存、写寄存器和烧录/)).toBeVisible();
  });
});

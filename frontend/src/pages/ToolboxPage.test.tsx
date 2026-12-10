import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import ToolboxPage from './ToolboxPage';
import ToolWorkspacePage from './ToolWorkspacePage';

function renderToolbox(initial = '/toolbox') {
  return render(<MemoryRouter initialEntries={[initial]}><LocationProbe /><Routes><Route path="/toolbox" element={<ToolboxPage />} /><Route path="/toolbox/:toolId" element={<ToolWorkspacePage />} /></Routes></MemoryRouter>);
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}{location.search}</output>;
}

describe('ToolboxPage independent tool workspace', () => {
  it('shows the catalog without mounting every tool', () => {
    renderToolbox();
    expect(screen.getAllByRole('button', { name: /^打开/ })).toHaveLength(26);
    expect(screen.getByText('常用转换、校验与密码工具')).toBeVisible();
    expect(screen.getByRole('navigation', { name: '工程预算与时序分析目录' })).toBeVisible();
    expect(screen.getAllByRole('button', { name: '打开DMA 与环形缓冲区预算' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: '打开加解密与签名' })).toBeVisible();
    expect(screen.queryByText('Modbus 线序')).not.toBeInTheDocument();
    expect(screen.queryByText('每帧位数')).not.toBeInTheDocument();
  });

  it('opens a tool at an independent route and returns to the catalog', async () => {
    renderToolbox();
    fireEvent.click(screen.getByRole('button', { name: '打开CRC 与字节序' }));
    expect(await screen.findByText('Modbus 线序', {}, { timeout: 5000 })).toBeVisible();
    expect(screen.queryByText('每帧位数')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '返回工具箱' }));
    expect(screen.getByRole('navigation', { name: '常用工具目录' })).toBeVisible();
    expect(screen.getByRole('navigation', { name: '更多工具目录' })).toBeVisible();
    expect(screen.getByText('最近使用')).toBeVisible();
  });

  it.each([
    ['battery-budget', '电池续航与功耗预算'],
    ['i2c-budget', 'I²C 上拉与时序裕量'],
    ['dma-budget', 'DMA 与环形缓冲区预算'],
    ['interrupt-budget', '中断负载与响应时间'],
  ])('supports the direct URL for %s without catalog state', (id, title) => {
    const direct = renderToolbox(`/toolbox/${id}`);
    expect(screen.getByRole('heading', { name: title })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '返回工具箱' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/toolbox');
    direct.unmount();
  });

  it('safely handles unknown tools', () => {
    renderToolbox('/toolbox/not-found');
    expect(screen.getByText('未找到这个工具')).toBeVisible();
  });

  it('filters tools and persists favorites locally', () => {
    renderToolbox();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索工具' }), { target: { value: 'MAP' } });
    expect(screen.getByTestId('location')).toHaveTextContent('/toolbox?q=MAP');
    expect(screen.getAllByRole('button', { name: /^打开/ })).toHaveLength(2);
    expect(screen.getByRole('button', { name: '打开MAP 快速分析' })).toBeVisible();
    expect(screen.getByRole('button', { name: '打开故障调查' })).toBeVisible();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索工具' }), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '收藏CRC 与字节序' }));
    expect(screen.getByRole('button', { name: '取消收藏CRC 与字节序' })).toBeVisible();
  });

  it('restores validated catalog filters after opening a tool', () => {
    renderToolbox('/toolbox?category=calculation&q=DMA');
    expect(screen.getByRole('button', { name: '计算' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByRole('button', { name: /^打开/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '打开DMA 与环形缓冲区预算' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/toolbox/dma-budget');
    fireEvent.click(screen.getByRole('button', { name: '返回工具箱' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/toolbox?category=calculation&q=DMA');
    expect(screen.getByRole('textbox', { name: '搜索工具' })).toHaveValue('DMA');
  });

  it('degrades invalid catalog categories to all', () => {
    renderToolbox('/toolbox?category=not-real');
    expect(screen.getByRole('button', { name: '全部' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByRole('button', { name: /^打开/ })).toHaveLength(26);
  });
});

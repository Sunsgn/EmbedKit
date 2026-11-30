import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import ConstraintHubPage from './ConstraintHubPage';

describe('ConstraintHubPage', () => {
  it('shows truthful baseline and incomplete integration boundaries', () => {
    const { container } = render(<ConstraintHubPage />);
    expect(screen.getByRole('heading', { name: '嵌入式开发约束中心' })).toBeVisible();
    expect(screen.getByText('98 个文件')).toBeVisible();
    expect(screen.getByText('86 份 Markdown')).toBeVisible();
    expect(screen.getByText(/检查器单测 28 项、硬件 68\/0/)).toBeVisible();
    expect(screen.getByText(/信任状态为/)).toBeVisible();
    expect(screen.getByText(/stdio MCP 完整候选已覆盖 25 条稳定规则/)).toBeVisible();
    expect(screen.getByText(/正式发布验证门禁已支持离线 Ed25519/)).toBeVisible();
    expect(screen.getByRole('heading', { name: '已取证的权威包状态' })).toHaveClass('text-black');
    expect(screen.getByRole('heading', { name: '当前能力边界' })).toHaveClass('text-black');
    expect(container.innerHTML).not.toContain('yellow-');
  });

  it('previews software and hardware-aware routing without claiming execution', () => {
    const { container } = render(<ConstraintHubPage />);
    fireEvent.click(screen.getByRole('button', { name: '任务路由预览' }));
    fireEvent.change(screen.getByRole('textbox', { name: '任务内容' }), { target: { value: '实现嵌入式软件驱动并测量电池功耗' } });
    expect(screen.getByText('嵌入式软件')).toBeVisible();
    expect(screen.getByText('电子硬件')).toBeVisible();
    expect(screen.getByText('验证交付')).toBeVisible();
    expect(screen.getByText('SW-RESOURCE-001')).toBeVisible();
    expect(screen.getByText('TEST-POWER-001')).toBeVisible();
    expect(screen.getByText(/不等同于正式 Constraint Hub 响应/)).toBeVisible();
    expect(container.innerHTML).not.toContain('yellow-');
  });

  it('searches candidate rules and exposes adopted-candidate governance', () => {
    const { container } = render(<ConstraintHubPage />);
    fireEvent.click(screen.getByRole('button', { name: '候选规则目录' }));
    fireEvent.change(screen.getByRole('textbox', { name: '搜索候选规则' }), { target: { value: '资源' } });
    expect(screen.getByText(/显示 1 \/ 10 条/)).toBeVisible();
    expect(screen.getAllByText('SW-RESOURCE-001')).toHaveLength(2);
    fireEvent.change(screen.getByRole('textbox', { name: '搜索候选规则' }), { target: { value: 'PCB' } });
    expect(screen.getByText(/显示 0 \/ 10 条/)).toBeVisible();
    expect(screen.getByText(/完整 25 条软件、硬件、PCB、BOM 和验证候选规则通过只读 MCP 使用/)).toBeVisible();
    expect(screen.queryByText('SW-RESOURCE-001')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '迁移与治理' }));
    expect(screen.getByRole('heading', { name: 'AI 工具开箱即用' })).toBeVisible();
    expect(screen.getByText(/仓库已内置项目级 MCP 配置/)).toBeVisible();
    expect(screen.getByText('.codex/config.toml')).toBeVisible();
    expect(screen.getByText('.mcp.json')).toBeVisible();
    expect(screen.getByText('.gemini/settings.json')).toBeVisible();
    expect(screen.getByText(/请先调用 embedkit_constraints 获取本任务的软件和硬件约束/)).toBeVisible();
    expect(screen.getAllByText('项目配置已内置，无需编辑')).toHaveLength(3);
    screen.getAllByText('项目配置已内置，无需编辑').forEach(item => expect(item).toHaveClass('text-black'));
    expect(screen.getByText(/五项只读 MCP 工具提供 25 条稳定候选规则/)).toBeVisible();
    expect(screen.getByText(/formalRelease=false/)).toBeVisible();
    expect(screen.getByText('HW-BASELINE-001')).toBeVisible();
    expect(screen.getAllByText('候选已采纳')).toHaveLength(3);
    screen.getAllByText('候选已采纳').forEach(item => expect(item).toHaveClass('text-black'));
    expect(screen.getByText('≈ 2048')).toBeVisible();
    expect(container.innerHTML).not.toContain('yellow-');
  });
});

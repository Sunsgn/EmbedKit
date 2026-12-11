import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import StructuredMarkdown from './StructuredMarkdown';

describe('StructuredMarkdown response classification', () => {
  it('keeps analysis, risks and conclusions in distinct sections', () => {
    render(<StructuredMarkdown content={'## 分析\n启动路径来自 reset_handler。\n\n## 风险与未知项\n中断配置尚未验证。\n\n## 结论\n需要先采集运行轨迹。'} />);

    const analysisHeading = screen.getByRole('heading', { name: '分析' });
    const riskHeading = screen.getByRole('heading', { name: '风险与未知项' });
    const conclusionHeading = screen.getByRole('heading', { name: '结论' });
    expect(analysisHeading).toHaveClass('font-bold', 'text-black', 'bg-blue-300/90');
    expect(riskHeading).toHaveClass('font-bold', 'text-black', 'bg-blue-300/90');
    expect(conclusionHeading).toHaveClass('font-bold', 'text-black', 'bg-amber-300/90');
    expect(within(analysisHeading).getByText('分析', { selector: 'span' })).toHaveClass('font-bold', 'text-black');
    expect(within(riskHeading).getByText('分析', { selector: 'span' })).toBeVisible();
    expect(within(conclusionHeading).getByText('结论', { selector: 'span' })).toHaveClass('font-bold', 'text-black');
  });

  it('does not mislabel a recommendation or verification method as a conclusion', () => {
    render(<StructuredMarkdown content={'## 建议\n增加超时。\n\n## 后续验证方法\n执行集成测试。'} />);

    expect(screen.getAllByText('分析', { selector: 'span' })).toHaveLength(2);
    expect(screen.queryByText('结论', { selector: 'span' })).not.toBeInTheDocument();
  });

  it('renders compound unknown and verification headings with a readable analysis treatment', () => {
    render(<StructuredMarkdown content={'## 分析未知项与后续验证\n仍需在真实设备上复测。'} />);

    const heading = screen.getByRole('heading', { name: '分析未知项与后续验证' });
    expect(heading).toHaveClass('font-bold', 'text-black', 'bg-blue-300/90');
    expect(screen.getByText('仍需在真实设备上复测。')).toBeVisible();
  });

  it('keeps live body, quotes, code and tables readable without overriding semantic heading colors', () => {
    render(<StructuredMarkdown live content={'## 分析未知项与后续验证\n正文证据。\n\n> 引用证据\n\n```text\nraw evidence\n```\n\n| 项目 | 状态 |\n| --- | --- |\n| 设备复测 | NOT_RUN |'} />);

    const output = screen.getByText('正文证据。').parentElement;
    expect(output).toHaveClass('ai-live-output', 'text-gray-100');
    expect(screen.getByRole('heading', { name: '分析未知项与后续验证' })).toHaveClass('text-black');
    expect(screen.getByText('引用证据').closest('blockquote')).toHaveClass('text-gray-200');
    expect(screen.getByText('raw evidence').closest('pre')).toHaveClass('text-gray-100');
    expect(screen.getByRole('columnheader', { name: '项目' }).closest('thead')).toHaveClass('bg-blue-300/90', 'text-black');
  });
});

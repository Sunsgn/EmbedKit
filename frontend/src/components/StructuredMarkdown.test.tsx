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
});

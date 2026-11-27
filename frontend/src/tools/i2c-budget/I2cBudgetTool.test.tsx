import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as browserDownload from '../../services/browserDownload';
import I2cBudgetTool from './I2cBudgetTool';

describe('I2cBudgetTool workflow', () => {
  beforeEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

  it('calculates auditable margins and exports three evidence formats', async () => {
    const download = vi.spyOn(browserDownload, 'downloadBrowserText').mockReturnValue({ fileName: 'i2c.json' });
    render(<I2cBudgetTool />);
    fireEvent.change(screen.getByLabelText('实测上升时间 ns'), { target: { value: '220' } });
    fireEvent.click(screen.getByRole('button', { name: '计算上拉与时序裕量' }));
    await waitFor(() => expect(screen.getByText('分析结果')).toBeVisible());
    expect(screen.getByText(/算法 i2c-pullup-timing-budget v1.0.0/)).toBeVisible();
    expect(screen.getByText('上拉允许范围')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'JSON 证据' }));
    fireEvent.click(screen.getByRole('button', { name: '结论 CSV' }));
    fireEvent.click(screen.getByRole('button', { name: 'Markdown 报告' }));
    expect(download).toHaveBeenCalledTimes(3);
    expect(download.mock.calls[0][0]).toContain('"inputDigest"');
    expect(download.mock.calls[1][0]).toContain('i2c.frequency_margin');
    expect(download.mock.calls[2][0]).toContain('能力边界');
  });

  it('shows an invalid-input failure and removes stale analysis', async () => {
    render(<I2cBudgetTool />);
    fireEvent.click(screen.getByRole('button', { name: '计算上拉与时序裕量' }));
    await waitFor(() => expect(screen.getByText('分析结果')).toBeVisible());
    fireEvent.change(screen.getByLabelText('总线电容 pF'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: '计算上拉与时序裕量' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('总线电容必须是'));
    expect(screen.queryByText('分析结果')).not.toBeInTheDocument();
  });

  it('saves, restores, and deletes a local scenario', async () => {
    render(<I2cBudgetTool />);
    fireEvent.change(screen.getByLabelText('保存名称'), { target: { value: '现场总线' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('已保存方案'));
    fireEvent.change(screen.getByLabelText('方案名称'), { target: { value: '临时修改' } });
    const option = screen.getByRole('option', { name: '现场总线' }) as HTMLOptionElement;
    fireEvent.change(screen.getByLabelText('本地方案'), { target: { value: option.value } });
    expect(screen.getByLabelText('方案名称')).toHaveValue('400 kHz 传感器总线');
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(screen.queryByRole('option', { name: '现场总线' })).not.toBeInTheDocument();
  });

  it('imports valid devices and isolates bad CSV rows', async () => {
    render(<I2cBudgetTool />);
    const csv = 'id,name,vol_max_v,sink_current_a\nsensor2,器件二,0.4,0.003\nbad,坏行,x,0.003';
    fireEvent.change(screen.getByLabelText('导入 I2C 器件 CSV'), { target: { files: [new File([csv], 'devices.csv', { type: 'text/csv' })] } });
    await waitFor(() => expect(screen.getByText(/已导入 1 个器件；隔离 1 行/)).toBeVisible());
    expect(screen.getByText('CSV 隔离行 1 条')).toBeVisible();
    expect(screen.getByLabelText('器件 1 名称')).toHaveValue('器件二');
  });
});

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import * as browserDownload from '../../services/browserDownload';
import AdcTool from './AdcTool';

describe('AdcTool engineering workflow', () => {
  it('shows tolerance and settling evidence, validates paired inputs, and exports', () => {
    const download = vi.spyOn(browserDownload, 'downloadBrowserText').mockReturnValue({ fileName: 'adc.csv' });
    render(<AdcTool />);
    expect(screen.getByText('ADC 引脚容差范围')).toBeVisible();
    expect(screen.getByText(/满足 · 需/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '导出 CSV' }));
    expect(download).toHaveBeenCalledWith(expect.stringContaining('source_voltage_min'), expect.stringMatching(/^adc-analysis-/), 'text/csv;charset=utf-8');
    fireEvent.change(screen.getByLabelText('采样时间 ns'), { target: { value: '' } });
    expect(screen.getByRole('alert')).toHaveTextContent('必须同时');
  });
});

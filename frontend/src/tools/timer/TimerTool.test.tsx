import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import * as browserDownload from '../../services/browserDownload';
import TimerTool from './TimerTool';

describe('TimerTool target workflow', () => {
  it('finds candidates, changes mode, reports invalid targets, and exports evidence', () => {
    const download = vi.spyOn(browserDownload, 'downloadBrowserText').mockReturnValue({ fileName: 'timer.csv' });
    render(<TimerTool />);
    expect(screen.getByText('按目标反求候选')).toBeVisible();
    expect(screen.getByText('35999')).toBeVisible();
    fireEvent.change(screen.getByLabelText('计数模式'), { target: { value: 'center-aligned' } });
    expect(screen.getByText('17999')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '导出 CSV' }));
    expect(download).toHaveBeenCalledWith(expect.stringContaining('actual_frequency_hz'), expect.stringMatching(/^timer-pwm-candidates-/), 'text/csv;charset=utf-8');
    fireEvent.change(screen.getByLabelText('目标频率 Hz'), { target: { value: '0' } });
    expect(screen.getByRole('alert')).toHaveTextContent('目标频率必须大于 0');
  });
});

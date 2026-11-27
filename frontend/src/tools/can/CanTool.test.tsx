import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import * as browserDownload from '../../services/browserDownload';
import CanTool from './CanTool';

describe('CanTool', () => {
  it('keeps single-frame analysis and shows response-time evidence', () => {
    render(<CanTool />);
    expect(screen.getByText('0x123')).toBeVisible();
    expect(screen.getByText('Control')).toBeVisible();
    expect(screen.getByText('Status')).toBeVisible();
    expect(screen.getByText('2 / 0')).toBeVisible();
    expect(screen.getAllByText('满足')).toHaveLength(2);
  });

  it('isolates a damaged CSV row without discarding valid messages', () => {
    render(<CanTool />);
    fireEvent.change(screen.getByLabelText('CAN 周期报文清单'), { target: { value: 'name,id,format,dlc,period_ms\nGood,100,std,8,10\nBad,XYZ,std,8,20' } });
    expect(screen.getByText('1 行未参与计算')).toBeVisible();
    expect(screen.getByText(/行 3：CAN ID 必须是十六进制数/)).toBeVisible();
    expect(screen.getByText('Good')).toBeVisible();
  });

  it('exports versioned response-time JSON evidence', () => {
    const download = vi.spyOn(browserDownload, 'downloadBrowserText').mockReturnValue({ fileName: 'can-response.json' });
    render(<CanTool />);
    fireEvent.click(screen.getByRole('button', { name: '导出 JSON 证据' }));
    const report = JSON.parse(download.mock.calls[0][0]);
    expect(report).toMatchObject({ schema: 'embedkit.can-schedule-analysis', version: 2, messageCount: 2, source: { name: 'periodic-messages.csv' } });
    expect(report.messages[0]).toEqual(expect.objectContaining({ priority: 1, responseTimeUs: expect.any(Number), schedulable: true }));
  });
});

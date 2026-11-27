import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import * as browserDownload from '../../services/browserDownload';
import MapTrendPanel from './MapTrendPanel';

const map = (size: string) => `Memory Configuration
Name Origin Length Attributes
FLASH 0x08000000 0x10000 xr
RAM 0x20000000 0x4000 xrw
Linker script and memory map
.text 0x08000000 ${size}
.data 0x20000000 0x20`;

describe('MapTrendPanel', () => {
  it('imports ordered real MAP versions and exports reproducible trend evidence', async () => {
    const download = vi.spyOn(browserDownload, 'downloadBrowserText').mockReturnValue({ fileName: 'trend.json' });
    render(<MapTrendPanel />);
    fireEvent.change(screen.getByLabelText('批量导入 MAP 趋势'), { target: { files: [new File([map('0x100')], 'v1.map'), new File([map('0x120')], 'v2.map')] } });
    await waitFor(() => expect(screen.getByText('可比相邻区间 1/1')).toBeVisible());
    expect(screen.getByLabelText('MAP 趋势版本 1')).toHaveValue('v1');
    expect(screen.getAllByText('+32 B')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'JSON 证据' }));
    expect(JSON.parse(download.mock.calls[0][0])).toMatchObject({ schema: 'embedkit.map-trend.v1', pointCount: 2, comparableTransitions: 1 });
  });
});

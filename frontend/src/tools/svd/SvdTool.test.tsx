import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import SvdTool from './SvdTool';

const svd = '<device><name>Demo</name><peripherals><peripheral><name>GPIOA</name><baseAddress>0x40020000</baseAddress><access>read-write</access><registers><register><name>MODER</name><addressOffset>0</addressOffset><size>32</size><resetValue>0</resetValue><fields><field><name>MODE0</name><bitOffset>0</bitOffset><bitWidth>2</bitWidth></field></fields></register></registers></peripheral></peripherals></device>';

describe('SVD register dump workflow', () => {
  it('decodes real address-value rows, isolates bad rows, and enables export', async () => {
    render(<SvdTool />);
    const file = new File([svd], 'device.svd', { type: 'application/xml' });
    Object.defineProperty(file, 'text', { value: vi.fn().mockResolvedValue(svd) });
    fireEvent.change(screen.getByLabelText('导入 SVD 文件'), { target: { files: [file] } });
    expect(await screen.findByText(/device\.svd · Demo/)).toBeVisible();
    fireEvent.change(screen.getByLabelText('SVD 寄存器转储'), { target: { value: '0x40020000=0x00000001\nbad row' } });
    expect(screen.getByText('匹配 1 条')).toBeVisible();
    expect(screen.getByText('坏行/未匹配 1 条')).toBeVisible();
    expect(screen.getByText('MODE0=1')).toBeVisible();
    expect(screen.getByRole('button', { name: '导出转储 CSV' })).toBeEnabled();
  });
});

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import BinaryTool from './BinaryTool';

describe('BinaryTool', () => {
  it('analyzes a real local file with explicit address and exports evidence', async () => {
    render(<BinaryTool />);
    const current = new File([Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, ...new Array(20).fill(0xff)])], 'app.bin');
    fireEvent.change(screen.getByLabelText(/选择当前 BIN/), { target: { files: [current] } });
    await waitFor(() => expect(screen.getByText('app.bin')).toBeVisible());
    expect(screen.getByText('ELF 可执行/目标文件')).toBeVisible();
    expect(screen.getByRole('button', { name: '导出分析 JSON' })).toBeEnabled();
    expect(screen.getByLabelText('当前 BIN 基地址')).toHaveValue('0x00000000');
  });

  it('compares baseline and current images at user-supplied bases', async () => {
    render(<BinaryTool />);
    fireEvent.change(screen.getByLabelText(/选择当前 BIN/), { target: { files: [new File([Uint8Array.from([9, 3, 4, 5])], 'new.bin')] } });
    fireEvent.change(screen.getByLabelText(/选择基线 BIN/), { target: { files: [new File([Uint8Array.from([1, 2, 3, 4])], 'old.bin')] } });
    fireEvent.change(screen.getByLabelText('当前 BIN 基地址'), { target: { value: '0x1001' } });
    fireEvent.change(screen.getByLabelText('基线 BIN 基地址'), { target: { value: '0x1000' } });
    await waitFor(() => expect(screen.getByText('BIN 版本差异')).toBeVisible());
    expect(screen.getByText('新增 1 B')).toBeVisible();
    expect(screen.getByText('删除 1 B')).toBeVisible();
    expect(screen.getByText('变化 1 B')).toBeVisible();
    expect(screen.getByRole('button', { name: '导出差异 CSV' })).toBeEnabled();
  });
});

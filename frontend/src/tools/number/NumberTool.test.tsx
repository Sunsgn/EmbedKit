import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import NumberTool from './NumberTool';

describe('NumberTool engineering workflows', () => {
  beforeEach(() => localStorage.clear());

  it('keeps the original arbitrary precision conversion workflow', () => {
    render(<NumberTool />);
    fireEvent.change(screen.getByLabelText('整数输入'), { target: { value: '9007199254740993' } });
    expect(screen.getByText('0x20000000000001')).toBeVisible();
  });

  it('shows deterministic bitfield and byte-order results', () => {
    render(<NumberTool />);
    expect(screen.getByText('0x3C')).toBeVisible();
    expect(screen.getByText('44 33 22 11')).toBeVisible();
  });

  it('isolates invalid rows in both batch workflows', () => {
    render(<NumberTool />);
    fireEvent.click(screen.getByLabelText('每行一个整数批量转换'));
    fireEvent.change(screen.getByLabelText('整数输入'), { target: { value: '255\nbad\n16' } });
    expect(screen.getAllByText('正常')).toHaveLength(3);
    expect(screen.getByText(/输入与当前进制不匹配/)).toBeVisible();
    fireEvent.change(screen.getByLabelText('字节序 HEX 输入'), { target: { value: '11 22 33 44\n11' } });
    expect(screen.getByText(/4 的倍数/)).toBeVisible();
  });

  it('saves reusable parameters and exposes CSV and Markdown exports', () => {
    render(<NumberTool />);
    fireEvent.change(screen.getByLabelText('参数预设名称'), { target: { value: '寄存器位域' } });
    fireEvent.click(screen.getByRole('button', { name: '保存预设' }));
    expect(screen.getByText('已保存预设“寄存器位域”')).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'CSV' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: 'Markdown' }).length).toBeGreaterThan(0);
  });
});

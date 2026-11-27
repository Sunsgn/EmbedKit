import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import SrecTool from './SrecTool';

describe('SrecTool', () => {
  it('shows deterministic layout and explicit export controls', () => {
    render(<MemoryRouter><SrecTool /></MemoryRouter>);
    expect(screen.getByText('3 / 1')).toBeVisible();
    expect(screen.getByText('1 / 0')).toBeVisible();
    expect(screen.getByRole('button', { name: '导出 BIN' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '导出布局 JSON' })).toBeEnabled();
    expect(screen.getByLabelText('SREC BIN 填充值')).toHaveValue('0xFF');
  });
});

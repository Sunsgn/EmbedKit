import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import FirmwarePartitionPanel from './FirmwarePartitionPanel';

describe('FirmwarePartitionPanel', () => {
  it('validates real addressed segments and exposes portable evidence', () => {
    render(<FirmwarePartitionPanel segments={[{ name: 'boot.bin', address: 0x08000000, bytes: new Uint8Array(16) }]} />);
    expect(screen.getByText('全部固件段满足分区约束')).toBeVisible();
    expect(screen.getByText('boot.bin')).toBeVisible();
    expect(screen.getByRole('button', { name: 'JSON 证据' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'CSV' })).toBeEnabled();
  });
});

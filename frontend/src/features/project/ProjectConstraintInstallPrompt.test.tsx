import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ProjectConstraintInstallPrompt from './ProjectConstraintInstallPrompt';

describe('ProjectConstraintInstallPrompt', () => {
  it('returns the explicit install choice for an import', () => {
    const onContinue = vi.fn();
    render(<ProjectConstraintInstallPrompt action="import" onContinue={onContinue} onCancel={vi.fn()} />);

    expect(screen.getByRole('dialog', { name: '安装约束文档？' })).toBeVisible();
    expect(screen.getByText(/导入已有工程时/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '安装并继续' }));
    expect(onContinue).toHaveBeenCalledWith(true);
  });

  it('can continue without installation or cancel without continuing', () => {
    const onContinue = vi.fn(), onCancel = vi.fn();
    const { rerender } = render(<ProjectConstraintInstallPrompt action="create" onContinue={onContinue} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: '不安装并继续' }));
    expect(onContinue).toHaveBeenCalledWith(false);

    rerender(<ProjectConstraintInstallPrompt action="create" onContinue={onContinue} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onContinue).toHaveBeenCalledTimes(1);
  });
});

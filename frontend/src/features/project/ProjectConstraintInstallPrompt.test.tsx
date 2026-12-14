import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ProjectConstraintInstallPrompt from './ProjectConstraintInstallPrompt';

describe('ProjectConstraintInstallPrompt', () => {
  it('returns the explicit install choice for an import', () => {
    const onContinue = vi.fn();
    render(<ProjectConstraintInstallPrompt action="import" onContinue={onContinue} onCancel={vi.fn()} />);

    expect(screen.getByRole('dialog', { name: '选择工程约束' })).toBeVisible();
    expect(screen.getByText(/导入已有工程时/)).toBeVisible();
    expect(screen.getByText(/通用安装不会生成 CLAUDE\.md/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '安装嵌入式约束并继续' }));
    expect(onContinue).toHaveBeenCalledWith('embedded');
  });

  it('can continue without installation or cancel without continuing', () => {
    const onContinue = vi.fn(), onCancel = vi.fn();
    const { rerender } = render(<ProjectConstraintInstallPrompt action="create" onContinue={onContinue} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: '不安装并继续' }));
    expect(onContinue).toHaveBeenCalledWith('none');

    rerender(<ProjectConstraintInstallPrompt action="create" onContinue={onContinue} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onContinue).toHaveBeenCalledTimes(1);
  });
});

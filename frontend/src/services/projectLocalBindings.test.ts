import { describe, expect, it } from 'vitest';
import { deleteProjectLocalBinding, getProjectLocalBinding, saveProjectLocalBinding } from './projectLocalBindings';

describe('project local bindings', () => {
  it('keeps an absolute path in local-only storage and supports replacement and deletion', () => {
    saveProjectLocalBinding({ projectId: 'p1', path: 'D:\\firmware', bindingId: 'binding-1', verifiedAt: '2026-10-15T00:00:00.000Z' });
    saveProjectLocalBinding({ projectId: 'p1', path: 'E:\\moved', bindingId: 'binding-2', verifiedAt: '2026-10-15T01:00:00.000Z' });
    expect(getProjectLocalBinding('p1')?.path).toBe('E:\\moved');
    expect(getProjectLocalBinding('p1')?.bindingId).toBe('binding-2');
    deleteProjectLocalBinding('p1');
    expect(getProjectLocalBinding('p1')).toBeNull();
  });

  it('keeps verified constraint installation evidence only in the local binding', () => {
    saveProjectLocalBinding({ projectId: 'p2', path: 'D:\\existing', verifiedAt: '2026-12-01T00:00:00.000Z', constraintInstallation: { packageDigest: 'a'.repeat(64), installedAt: '2026-12-01T00:00:00.000Z', createdFiles: 64, updatedEntries: 1 } });
    expect(getProjectLocalBinding('p2')?.constraintInstallation).toMatchObject({ packageDigest: 'a'.repeat(64), createdFiles: 64, updatedEntries: 1 });
  });
});

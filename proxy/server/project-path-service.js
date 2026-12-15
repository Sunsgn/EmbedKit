import { spawn } from 'node:child_process';

export function createProjectPathService({ resolveProjectBinding, platform = process.platform, spawnProcess = spawn } = {}) {
  if (!resolveProjectBinding) throw new Error('Project path service requires binding resolver');
  return {
    async open(bindingId) {
      if (typeof bindingId !== 'string' || !bindingId) throw Object.assign(new Error('缺少项目目录授权'), { code: 'PROJECT_BINDING_REQUIRED' });
      const { path } = await resolveProjectBinding(bindingId);
      const command = platform === 'win32' ? ['explorer.exe', [path]] : platform === 'darwin' ? ['open', [path]] : ['xdg-open', [path]];
      const child = spawnProcess(command[0], command[1], { shell: false, windowsHide: true, detached: true, stdio: 'ignore' });
      child.unref?.();
      return { opened: true };
    },
  };
}

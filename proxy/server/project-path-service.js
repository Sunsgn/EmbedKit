import { spawn } from 'node:child_process';

export function createProjectPathService({ resolveProjectBinding, platform = process.platform, spawnProcess = spawn } = {}) {
  if (!resolveProjectBinding) throw new Error('Project path service requires binding resolver');
  return {
    async open(bindingId) {
      if (typeof bindingId !== 'string' || !bindingId) throw Object.assign(new Error('缺少项目目录授权'), { code: 'PROJECT_BINDING_REQUIRED' });
      const { path } = await resolveProjectBinding(bindingId);
      const command = platform === 'win32' ? ['explorer.exe', [path]] : platform === 'darwin' ? ['open', [path]] : ['xdg-open', [path]];
      // This is a GUI process on Windows. Hiding the child window is both
      // unnecessary and, with some Local Agent launch contexts, prevents
      // Explorer from becoming visible. Also surface spawn failures instead
      // of reporting success before anything was started.
      const child = spawnProcess(command[0], command[1], { shell: false, windowsHide: platform !== 'win32', detached: true, stdio: 'ignore' });
      await new Promise((resolve, reject) => {
        let settled = false;
        const succeed = () => { if (!settled) { settled = true; resolve(); } };
        const fail = error => { if (!settled) { settled = true; reject(Object.assign(new Error(`无法打开项目目录：${error?.message || error}`), { code: 'PROJECT_PATH_OPEN_FAILED', cause: error })); } };
        child.once?.('spawn', succeed);
        child.once?.('error', fail);
        // Test doubles and a few compatible spawners do not emit `spawn`.
        if (!child.once) succeed();
        else setImmediate(succeed);
      });
      child.unref?.();
      return { opened: true };
    },
  };
}

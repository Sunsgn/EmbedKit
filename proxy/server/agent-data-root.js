import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

export function resolveAgentDataRoot({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  const paths = platform === 'win32' ? win32 : posix;
  const override = env.EMBEDKIT_AGENT_DATA_ROOT;
  if (override) {
    if (!paths.isAbsolute(override)) throw new Error('EMBEDKIT_AGENT_DATA_ROOT must be absolute');
    return paths.resolve(override);
  }
  if (!paths.isAbsolute(home)) throw new Error('Agent home directory must be absolute');
  if (platform === 'win32') {
    const base = env.LOCALAPPDATA;
    if (base && !paths.isAbsolute(base)) throw new Error('LOCALAPPDATA must be absolute');
    return paths.join(base || paths.join(home, 'AppData', 'Local'), 'EmbedKit');
  }
  if (platform === 'darwin') return paths.join(home, 'Library', 'Application Support', 'EmbedKit');
  const base = env.XDG_DATA_HOME;
  if (base && !paths.isAbsolute(base)) throw new Error('XDG_DATA_HOME must be absolute');
  return paths.join(base || paths.join(home, '.local', 'share'), 'embedkit');
}

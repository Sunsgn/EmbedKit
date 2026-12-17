import { createHash, randomUUID } from 'crypto';
import { spawn } from 'child_process';
import { access, lstat, mkdir, realpath, rm, stat, writeFile } from 'fs/promises';
import { delimiter, join, relative, resolve, basename } from 'path';
import { readCodexCachedModels, readCodexConfiguredModel, readCodexConfiguredProvider, readCodexTurnModel } from './codex-session-model.js';
import { MERGED_CONSTRAINT_PATH, mergedConstraintPromptPrefix } from './project-constraint-merged.js';

export const AI_CLI_API_VERSION = 1;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_LIVE_PREVIEW_CHARS = 64 * 1024;
const MAX_SESSIONS = 8;
export const MAX_AI_CLI_ADDITIONAL_DIRECTORIES = 4;
const SESSION_TTL_MS = 30 * 60 * 1000;
const TOOL_PROBE_TIMEOUT_MS = 10_000;
export const DEFAULT_AI_CLI_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
export const MIN_AI_CLI_IDLE_TIMEOUT_MS = 60 * 1000;
export const MAX_AI_CLI_IDLE_TIMEOUT_MS = 60 * 60 * 1000;
const configuredDefaultIdleTimeoutMs = () => process.env.EMBEDKIT_AI_CLI_IDLE_TIMEOUT_MS === undefined ? DEFAULT_AI_CLI_IDLE_TIMEOUT_MS : Number(process.env.EMBEDKIT_AI_CLI_IDLE_TIMEOUT_MS);
const AI_CLI_ACCESS_MODES = new Set(['read-only', 'workspace-write', 'elevated']);
const AI_CLI_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const AI_CLI_API_KEY_MAX_CHARS = 4096;
const providerCredential = (id, name, environmentVariable) => Object.freeze({ id, name, environmentVariable });
const MERGED_CONSTRAINT_MAX_BYTES = 1024 * 1024;
const MAX_AI_CLI_IMAGES = 4;
const MAX_AI_CLI_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_AI_CLI_IMAGE_TOTAL_BYTES = 12 * 1024 * 1024;
const AI_CLI_IMAGE_TYPES = new Map([['image/png', '.png'], ['image/jpeg', '.jpg'], ['image/webp', '.webp']]);
// Keep this per-turn prompt deliberately short. The detailed rules already live
// in the merged project constraints; this is only a compact execution gate.
const ENGINEERING_EXECUTION_PROMPT = '需要证据时先读取/执行；失败或受限须说明；不要把推断写成事实。';
const ENGINEERING_EXECUTION_PROMPT_V2 = '先判断任务需要的最小证据范围；只有需要证据时才读取文件或执行命令，并记录实际来源（文件、行号、命令、退出码或原始输出位置）。先取证再下结论；证据不足、读取/执行失败、权限不足、工具缺失或环境受限时，明确说明实际状态、原因、影响、恢复方式和未验证项，不得用猜测补齐。输出时严格区分：已验证事实、用户提供信息、推断、建议和待办；推断必须标注依据与可信度，不得写成事实。普通问题只回答当前问题，不自动生成会话总结；只有用户要求总结、阶段结束或需要交付时，才提炼关键结论、证据、风险和下一步，并控制上下文与输出长度。';
const EVIDENCE_TASK_PATTERN = /工程|源码|日志|故障|失败|测试|构建|诊断|验证|检查|原因|修复|优化|运行|inspect|analy[sz]e|debug|test|build|check/u;
const REPORT_TASK_PATTERN = /比较|对比|方案|差异|报告|归档|导出/u;
const promptGuidance = prompt => {
  const evidence = EVIDENCE_TASK_PATTERN.test(prompt);
  const report = REPORT_TASK_PATTERN.test(prompt);
  return `${evidence ? `\n${ENGINEERING_EXECUTION_PROMPT_V2}` : ''}${report ? '\n需要比较或交付时使用简洁 Markdown；比较对象使用表格，并给出可执行建议。' : ''}`;
};
const normalizeAccessMode = value => { const mode = value ?? 'workspace-write'; if (!AI_CLI_ACCESS_MODES.has(mode)) throw new Error('AI CLI access mode must be read-only, workspace-write, or elevated'); return mode; };
const normalizeModel = value => { const model = typeof value === 'string' ? value.trim() : ''; if (model && !AI_CLI_MODEL_PATTERN.test(model)) throw new Error('AI CLI model must be empty or a 1-128 character model ID'); return model; };
const reportedModel = value => typeof value === 'string' && AI_CLI_MODEL_PATTERN.test(value) ? value : '';
const visibleOfficialOutput = value => value.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '');
const normalizeAdditionalBindingIds = value => {
  if (value === undefined) return Array();
  if (!Array.isArray(value) || value.length > MAX_AI_CLI_ADDITIONAL_DIRECTORIES) throw new Error(`AI CLI additional project bindings must be an array with at most ${MAX_AI_CLI_ADDITIONAL_DIRECTORIES} entries`);
  const ids = value.map(item => typeof item === 'string' ? item.trim() : '');
  if (ids.some(id => !id || id.length > 200) || new Set(ids).size !== ids.length) throw new Error('AI CLI additional project binding IDs must be unique non-empty strings');
  return ids;
};
const assertAdditionalDirectory = async path => {
  try { const info = await stat(path); if (info.isDirectory()) return; }
  catch { /* normalized below */ }
  throw new Error('An additional authorized project directory is unavailable; reconnect the AI session after updating project paths');
};
async function resolveMergedConstraintPath(cwd, required = false) {
  const directory = join(cwd, '.ai'), target = join(cwd, ...MERGED_CONSTRAINT_PATH.split('/'));
  let directoryInfo;
  try { directoryInfo = await lstat(directory); }
  catch (error) { if (error?.code === 'ENOENT' && !required) return ''; throw error?.code === 'ENOENT' ? new Error('Merged AI constraints file disappeared after session creation') : error; }
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) throw new Error('Merged AI constraints path is unsafe or exceeds the size limit');
  let targetInfo;
  try { targetInfo = await lstat(target); }
  catch (error) { if (error?.code === 'ENOENT' && !required) return ''; throw error?.code === 'ENOENT' ? new Error('Merged AI constraints file disappeared after session creation') : error; }
  if (!targetInfo.isFile() || targetInfo.isSymbolicLink() || targetInfo.size > MERGED_CONSTRAINT_MAX_BYTES) throw new Error('Merged AI constraints path is unsafe or exceeds the size limit');
  return MERGED_CONSTRAINT_PATH;
}
const structuredCliDiagnostic = output => {
  const messages = Array();
  for (const line of output.split(/\r?\n/)) try {
    const event = JSON.parse(line), message = typeof event.message === 'string' ? event.message : event.item?.type === 'error' && typeof event.item.message === 'string' ? event.item.message : typeof event.error === 'string' ? event.error : '';
    if (message && !messages.includes(message)) messages.push(message);
  } catch { /* ignore non-JSON output */ }
  return messages.slice(-3).join(' | ').slice(0, 1000);
};

const prepareAiCliImages = async (cwd, value) => {
  if (value === undefined) return { prompt: '', cleanup: async () => {} };
  if (!Array.isArray(value) || value.length > MAX_AI_CLI_IMAGES) throw new AiCliRequestError(`AI 图片附件最多 ${MAX_AI_CLI_IMAGES} 张`, { code: 'AI_CLI_IMAGE_LIMIT', statusCode: 400 });
  const root = join(cwd, '.embedkit-ai-attachments', randomUUID());
  const paths = Array();
  let totalBytes = 0;
  try {
    await mkdir(root, { recursive: true });
    for (const image of value) {
      const mimeType = typeof image?.mimeType === 'string' ? image.mimeType : '';
      const match = typeof image?.dataUrl === 'string' ? image.dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/) : null;
      if (!match || match[1] !== mimeType || !AI_CLI_IMAGE_TYPES.has(mimeType)) throw new AiCliRequestError('AI 图片附件格式无效，仅支持 PNG、JPEG 或 WebP', { code: 'AI_CLI_IMAGE_INVALID', statusCode: 400 });
      const bytes = Buffer.from(match[2].replace(/\s/g, ''), 'base64');
      if (!bytes.length || bytes.length > MAX_AI_CLI_IMAGE_BYTES || totalBytes + bytes.length > MAX_AI_CLI_IMAGE_TOTAL_BYTES) throw new AiCliRequestError('AI 图片附件超过单张 5 MiB 或合计 12 MiB 上限', { code: 'AI_CLI_IMAGE_LIMIT', statusCode: 400 });
      totalBytes += bytes.length;
      const filePath = join(root, `${paths.length + 1}${AI_CLI_IMAGE_TYPES.get(mimeType)}`);
      await writeFile(filePath, bytes, { flag: 'wx' });
      paths.push(filePath);
    }
    return {
      prompt: paths.length ? `\n\n图片附件已保存到当前工程临时目录，请使用可用的图像工具读取并分析：\n${paths.map(path => `- ${path}`).join('\n')}` : '',
      cleanup: () => rm(root, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
};

const codexActivityPhase = event => {
  if (event?.type === 'thread.started') return 'AI 会话已启动';
  if (event?.type === 'turn.started') return 'AI 正在分析任务';
  if (event?.type === 'turn.completed') return 'AI 已完成分析，正在返回结果';
  const itemType = event?.item?.type || '';
  if (event?.type === 'item.started') {
    if (itemType === 'command_execution') return 'AI 正在检查工程';
    if (itemType === 'mcp_tool_call') return 'AI 正在调用本地工具';
    if (itemType === 'file_change') return 'AI 正在修改工程文件';
    return 'AI 正在整理上下文';
  }
  if (event?.type === 'item.completed') {
    if (itemType === 'agent_message') return 'AI 已生成答复，正在收尾';
    if (itemType === 'command_execution') return '工程检查已完成，AI 继续分析';
    if (itemType === 'file_change') return '文件修改已完成，AI 正在验证';
    return 'AI 正在整理结论';
  }
  return '';
};

export class AiCliRequestError extends Error {
  constructor(message, { code, statusCode, recoverable = true } = {}) {
    super(message); this.name = 'AiCliRequestError'; this.code = code; this.statusCode = statusCode; this.recoverable = recoverable;
  }
}

const npmGlobalDirectories = (platform) => {
  if (platform === 'win32') {
    const dirs = [];
    const appdata = process.env.APPDATA;
    const localappdata = process.env.LOCALAPPDATA;
    const prefix = process.env.npm_config_prefix;
    if (prefix) dirs.push(join(prefix, 'node_modules'), prefix);
    if (appdata) dirs.push(join(appdata, 'npm'));
    if (localappdata) dirs.push(join(localappdata, 'npm'));
    const userProfile = process.env.USERPROFILE;
    if (userProfile) dirs.push(join(userProfile, 'AppData', 'Roaming', 'npm'));
    return dirs.filter(Boolean);
  }
  const dirs = [];
  const prefix = process.env.npm_config_prefix;
  if (prefix) dirs.push(join(prefix, 'bin'));
  dirs.push('/usr/local/bin', '/usr/bin', join(process.env.HOME || '', '.local', 'bin'));
  return dirs.filter(Boolean);
};
const pathDirectories = (platform = process.platform) => [...String(process.env.PATH || '').split(delimiter).filter(Boolean), ...new Set(npmGlobalDirectories(platform))];
const windowsCandidates = {
  codex: directory => [
    join(directory, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe'),
    join(directory, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-arm64', 'vendor', 'aarch64-pc-windows-msvc', 'bin', 'codex.exe'),
  ],
  claude: directory => [join(directory, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')],
  opencode: directory => [
    join(directory, 'node_modules', 'opencode-ai', 'bin', 'opencode.exe'),
    join(directory, 'node_modules', 'opencode-ai', 'bin', 'opencode.cmd'),
    join(directory, 'opencode.exe'),
    join(directory, 'opencode.cmd'),
    join(directory, 'opencode.bat'),
  ],
};

const isWindowsCommandShim = (executable, platform = process.platform) => platform === 'win32' && /\.(?:cmd|bat)$/i.test(executable);
const spawnCli = (processSpawner, executable, args, options = {}, platform = process.platform) => isWindowsCommandShim(executable, platform)
  ? processSpawner(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', executable, ...args], { ...options, shell: false })
  : processSpawner(executable, args, options);

async function firstExecutable(candidates) {
  for (const candidate of candidates) try { await access(candidate); return candidate; } catch { /* continue */ }
  return '';
}

export const defaultAiCliAdapters = [
  {
    id: 'codex', name: 'Codex CLI', versionArgs: ['--version'],
    authStatusArgs: ['login', 'status'],
    authLoginArgs: ['login'],
    credentialProviders: [providerCredential('openai', 'OpenAI', 'OPENAI_API_KEY')],
    outputFormat: 'jsonl',
    retainOutputEvent: event => event?.type === 'thread.started'
      || event?.type === 'error'
      || event?.type === 'turn.failed'
      || (event?.type === 'item.completed' && ['agent_message', 'error'].includes(event.item?.type)),
    previewEvent: event => event?.type === 'item.completed' && event.item?.type === 'agent_message' ? event.item.text || '' : '',
    resolve: platform => platform === 'win32' ? firstExecutable(pathDirectories(platform).flatMap(windowsCandidates.codex)) : Promise.resolve('codex'),
    args: session => session.vendorSessionId
      ? ['exec', 'resume', ...(session.model ? ['--model', session.model] : []), '-c', `sandbox_mode="${session.accessMode}"`, '-c', 'approval_policy="never"', '--json', '--skip-git-repo-check', session.vendorSessionId, '-']
      : ['exec', ...(session.model ? ['--model', session.model] : []), '-c', 'approval_policy="never"', '--json', '--sandbox', session.accessMode, '--skip-git-repo-check', '-C', session.cwd, '-'],
    readTurnModel: readCodexTurnModel,
    readConfiguredModel: readCodexConfiguredModel,
    readConfiguredProvider: readCodexConfiguredProvider,
    readCachedModels: readCodexCachedModels,
    parse(output) {
      let vendorSessionId = '', content = '';
      for (const line of output.split(/\r?\n/)) try { const event = JSON.parse(line); if (event.type === 'thread.started') vendorSessionId = event.thread_id || ''; if (event.type === 'item.completed' && event.item?.type === 'agent_message') content = event.item.text || content; } catch { /* ignore non-JSON diagnostics */ }
      return { vendorSessionId, content };
    },
  },
  {
    id: 'claude', name: 'Claude Code CLI', versionArgs: ['--version'],
    authStatusArgs: ['auth', 'status', '--text'],
    authLoginArgs: ['auth', 'login'],
    credentialProviders: [providerCredential('anthropic', 'Anthropic', 'ANTHROPIC_API_KEY')],
    resolve: platform => platform === 'win32' ? firstExecutable(pathDirectories(platform).flatMap(windowsCandidates.claude)) : Promise.resolve('claude'),
    args: session => ['-p', '--output-format', 'json', ...(session.model ? ['--model', session.model] : []), '--permission-mode', session.accessMode === 'workspace-write' ? 'acceptEdits' : 'plan', '--permission-prompts', 'none', ...(session.vendorSessionId ? ['--resume', session.vendorSessionId] : [])],
    previewOutput(output) { try { return JSON.parse(output.trim()).result || ''; } catch { return ''; } },
    parse(output) {
      const value = JSON.parse(output.trim());
      const models = Object.keys(value.modelUsage ?? {});
      return { vendorSessionId: value.session_id || '', content: value.result || '', actualModel: models.length === 1 ? models[0] : '' };
    },
  },
  {
    id: 'opencode', name: 'OpenCode CLI', versionArgs: ['--version'],
    modelArgs: ['models'],
    authStatusArgs: ['auth', 'list'],
    authLoginArgs: ['auth', 'login'],
    credentialProviders: [
      providerCredential('opencode', 'OpenCode 免费/内置', ''),
      providerCredential('openai', 'OpenAI', 'OPENAI_API_KEY'),
      providerCredential('anthropic', 'Anthropic', 'ANTHROPIC_API_KEY'),
      providerCredential('google', 'Google Gemini', 'GOOGLE_GENERATIVE_AI_API_KEY'),
      providerCredential('openrouter', 'OpenRouter', 'OPENROUTER_API_KEY'),
      providerCredential('groq', 'Groq', 'GROQ_API_KEY'),
      providerCredential('mistral', 'Mistral', 'MISTRAL_API_KEY'),
      providerCredential('xai', 'xAI', 'XAI_API_KEY'),
      providerCredential('zhipuai', '智谱 AI', 'ZHIPU_API_KEY'),
      providerCredential('alibaba-cn', '通义千问（中国）', 'DASHSCOPE_API_KEY'),
      providerCredential('deepseek', 'DeepSeek', 'DEEPSEEK_API_KEY'),
      providerCredential('moonshotai-cn', 'Moonshot AI / Kimi（中国）', 'MOONSHOT_API_KEY'),
      providerCredential('siliconflow-cn', '硅基流动（中国）', 'SILICONFLOW_CN_API_KEY'),
      providerCredential('minimax-cn', 'MiniMax（中国）', 'MINIMAX_API_KEY'),
      providerCredential('volcengine', '火山引擎 Ark', 'ARK_API_KEY'),
      providerCredential('stepfun', '阶跃星辰（中国）', 'STEPFUN_API_KEY'),
      providerCredential('modelscope', '魔搭 ModelScope', 'MODELSCOPE_API_KEY'),
      providerCredential('xiaomi', '小米 MiMo', 'XIAOMI_API_KEY'),
    ],
    outputFormat: 'jsonl',
    promptTransport: 'argument',
    supportsAdditionalDirectories: false,
    retainOutputEvent: event => ['text', 'error'].includes(event?.type),
    previewEvent: event => event?.type === 'text' ? event.part?.text || '' : '',
    activityPhase: event => {
      if (event?.type === 'step_start') return 'OpenCode 正在分析任务';
      if (event?.type === 'tool_use') return 'OpenCode 正在调用本地工具';
      if (event?.type === 'text') return 'OpenCode 已生成答复，正在收尾';
      return '';
    },
    resolve: platform => platform === 'win32' ? firstExecutable(pathDirectories(platform).flatMap(windowsCandidates.opencode)) : Promise.resolve('opencode'),
    args: (session, prompt = '') => ['run', '--format', 'json', ...(session.model ? ['--model', session.model] : []), ...(session.vendorSessionId ? ['--session', session.vendorSessionId] : []), '--dir', session.cwd, prompt],
    parse(output) {
      let vendorSessionId = '', actualModel = '';
      const content = [];
      for (const line of output.split(/\r?\n/)) try {
        const event = JSON.parse(line);
        vendorSessionId ||= event.sessionID || '';
        const providerId = event.providerID || event.providerId || event.part?.providerID || event.part?.providerId || '';
        const modelId = event.modelID || event.modelId || event.part?.modelID || event.part?.modelId || '';
        const reported = typeof event.model === 'string' ? event.model : typeof event.part?.model === 'string' ? event.part.model : '';
        if (providerId && modelId) actualModel = `${providerId}/${modelId}`;
        else if (reported.includes('/')) actualModel = reported;
        if (event.type === 'text' && typeof event.part?.text === 'string' && event.part.text.trim()) content.push(event.part.text.trim());
      } catch { /* ignore non-JSON diagnostics */ }
      return { vendorSessionId, content: content.join('\n\n'), ...(actualModel ? { actualModel } : {}) };
    },
  },
];

export const resolveAiCliArgs = (adapter, session, prompt = '') => {
  const args = [...adapter.args(session, prompt)];
  if (session.additionalCwds?.length) {
    if (adapter.id === 'codex') {
      // Codex declares --add-dir as a top-level option. It must precede the
      // `exec` command, including for `exec resume`; placing it after the
      // subcommand makes newer Codex versions exit with code 2.
      args.unshift(...session.additionalCwds.flatMap(path => ['--add-dir', path]));
    }
    if (adapter.id === 'claude') {
      const permissionIndex = args.indexOf('--permission-mode');
      args.splice(permissionIndex >= 0 ? permissionIndex : args.length, 0, '--add-dir', ...session.additionalCwds);
    }
  }
  if (session.accessMode !== 'elevated') return args;
  if (adapter.id === 'codex') {
    const sandboxIndex = args.indexOf('--sandbox'); if (sandboxIndex >= 0) args[sandboxIndex + 1] = 'danger-full-access';
    const resumeConfigIndex = args.findIndex(value => value === 'sandbox_mode="elevated"'); if (resumeConfigIndex >= 0) args[resumeConfigIndex] = 'sandbox_mode="danger-full-access"';
  }
  if (adapter.id === 'claude') { const permissionIndex = args.indexOf('--permission-mode'); if (permissionIndex >= 0) args[permissionIndex + 1] = 'bypassPermissions'; }
  if (adapter.id === 'opencode') args.splice(args.length - 1, 0, '--auto');
  return args;
};

export function createAiCliService({ getDirectorySelection, resolveProjectBinding, adapters = defaultAiCliAdapters, processSpawner = spawn, platform = process.platform, now = Date.now, idleTimeoutMs = configuredDefaultIdleTimeoutMs(), scheduleTimeout = setTimeout, cancelTimeout = clearTimeout, credentialStore } = {}) {
  if (!Number.isInteger(idleTimeoutMs) || idleTimeoutMs < MIN_AI_CLI_IDLE_TIMEOUT_MS || idleTimeoutMs > MAX_AI_CLI_IDLE_TIMEOUT_MS) throw new Error(`AI CLI idle timeout must be ${MIN_AI_CLI_IDLE_TIMEOUT_MS}-${MAX_AI_CLI_IDLE_TIMEOUT_MS} ms`);
  const sessions = new Map(), running = new Map(), runtimeCredentials = new Map();
  let detectedTools = null;
  let credentialsLoaded = false;
  const ensureCredentialsLoaded = async () => {
    if (credentialsLoaded || !credentialStore) return;
    const stored = await credentialStore.load();
    for (const [key, value] of stored) runtimeCredentials.set(key, value);
    credentialsLoaded = true;
  };
  const credentialEnvironment = adapter => {
    const environment = { ...process.env };
    for (const provider of adapter.credentialProviders ?? Array()) {
      const credential = runtimeCredentials.get(`${adapter.id}:${provider.id}`);
      if (credential) environment[provider.environmentVariable] = credential;
    }
    return environment;
  };
  const credentialStatus = adapter => {
    const providers = (adapter.credentialProviders || []).map(provider => {
      if (!provider.environmentVariable) return { ...provider, state: 'configured', source: '无需凭据（CLI 内置/免费模型）' };
      const runtimeKey = `${adapter.id}:${provider.id}`, value = runtimeCredentials.get(runtimeKey) || process.env[provider.environmentVariable] || '';
      return { ...provider, state: value ? 'configured' : 'missing', source: value ? (runtimeCredentials.has(runtimeKey) ? (credentialStore ? 'Local Agent 本机加密存储' : 'EmbedKit Agent 内存') : `环境变量 ${provider.environmentVariable}`) : `未发现环境变量 ${provider.environmentVariable}`, ...(value ? { fingerprint: `sha256:${createHash('sha256').update(value).digest('hex').slice(0, 12)}` } : {}) };
    });
    if (!providers.length) return { state: 'unknown', method: 'unknown', source: 'CLI 未声明可配置凭据', configurable: false, providers };
    const configured = providers.filter(item => item.state === 'configured');
    return { state: configured.length ? 'configured' : 'unknown', method: configured.length ? 'api-key' : 'unknown', source: configured.length ? `${configured.length} 个供应商凭据已配置` : '未发现环境变量；CLI 登录状态未安全暴露', configurable: true, providers };
  };
  const publicSession = session => {
    const execution = running.get(session.id);
    return { id: session.id, toolId: session.toolId, toolName: session.toolName, model: session.model, actualModel: session.actualModel || undefined, state: execution ? 'running' : 'ready', createdAt: session.createdAt, updatedAt: session.updatedAt, expiresAt: new Date(session.expiresAt).toISOString(), turnCount: session.turnCount, accessMode: session.accessMode, constraintsPath: session.constraintsPath || undefined, cwd: session.cwd, execution: { transport: 'local-agent-cli', interactive: false, approvalPolicy: 'never', sandbox: session.accessMode === 'elevated' ? 'danger-full-access' : session.accessMode }, additionalDirectoryCount: session.additionalCwds.length, lastMessage: session.lastMessage || undefined, ...(execution ? { activity: { phase: execution.phase, startedAt: execution.startedAt, lastOutputAt: execution.lastOutputAt, outputBytes: execution.outputBytes, preview: execution.preview } } : {}) };
  };
  const prune = () => { const timestamp = now(); for (const [id, session] of sessions) if (session.expiresAt <= timestamp && !running.has(id)) sessions.delete(id); };
  const reserveSessionSlot = () => {
    while (sessions.size >= MAX_SESSIONS) {
      let oldestReady = '';
      for (const id of sessions.keys()) if (!running.has(id)) { oldestReady = id; break; }
      if (!oldestReady) throw new AiCliRequestError(`All ${MAX_SESSIONS} retained AI CLI sessions are running; stop one before connecting another`, { code: 'AI_CLI_CAPACITY', statusCode: 429 });
      sessions.delete(oldestReady);
    }
  };
  const detectTools = async () => {
    await ensureCredentialsLoaded();
    const results = await Promise.all(adapters.map(async adapter => {
      const executable = await adapter.resolve(platform);
      if (!executable) return { id: adapter.id, name: adapter.name, available: false, version: '', credential: credentialStatus(adapter) };
      const detected = await new Promise(resolve => {
        const child = spawnCli(processSpawner, executable, adapter.versionArgs, { windowsHide: true, shell: false }, platform); let output = '', settled = false;
        const finish = available => { if (settled) return; settled = true; clearTimeout(timer); resolve({ id: adapter.id, name: adapter.name, available, version: available ? output.trim().slice(0, 200) : '', executable: available ? executable : '', ...(Array.isArray(adapter.authStatusArgs) && Array.isArray(adapter.authLoginArgs) ? { officialAuth: true } : {}), credential: credentialStatus(adapter) }); };
        const append = chunk => { output += chunk.toString().slice(0, 500 - output.length); };
        const timer = setTimeout(() => { child.kill(); finish(false); }, TOOL_PROBE_TIMEOUT_MS); child.stdout.on('data', append); child.stderr.on('data', append); child.on('error', () => finish(false)); child.on('close', code => finish(code === 0));
      });
      const configuredModel = detected.available ? reportedModel(await adapter.readConfiguredModel?.()) : '';
      const availableModels = detected.available && adapter.readCachedModels ? await adapter.readCachedModels() : [];
      const configuredProvider = detected.available ? await adapter.readConfiguredProvider?.() : '';
      return { ...detected, ...(configuredModel ? { configuredModel } : {}), ...(availableModels.length ? { availableModels, modelCatalogSource: 'local-cache' } : {}), ...(configuredProvider && configuredProvider !== 'openai' ? { customProvider: true } : {}) };
    }));
    detectedTools = results; return { schemaVersion: AI_CLI_API_VERSION, tools: results.map(({ executable: _executable, ...safe }) => safe) };
  };
  const discoverModels = async toolId => {
    if (!detectedTools) await detectTools();
    const tool = detectedTools.find(item => item.id === toolId && item.available), adapter = adapters.find(item => item.id === toolId);
    if (!tool || !adapter) throw new AiCliRequestError('AI CLI 工具不可用', { code: 'AI_CLI_TOOL_MISSING', statusCode: 404 });
    if (!Array.isArray(adapter.modelArgs)) throw new AiCliRequestError(`${adapter.name} 未提供官方模型清单指令`, { code: 'AI_CLI_MODEL_DISCOVERY_UNSUPPORTED', statusCode: 400 });
    return await new Promise((resolve, reject) => {
      const child = spawnCli(processSpawner, tool.executable, adapter.modelArgs, { windowsHide: true, shell: false, env: credentialEnvironment(adapter) }, platform);
      let stdout = '', stderr = '', truncated = false, settled = false;
      const append = (current, chunk) => {
        const text = chunk.toString(), remaining = 256 * 1024 - current.length;
        if (text.length > remaining) truncated = true;
        return remaining > 0 ? current + text.slice(0, remaining) : current;
      };
      const finish = (error, code) => {
        if (settled) return; settled = true; clearTimeout(timer);
        if (error) { reject(error); return; }
        if (code !== 0) { reject(new AiCliRequestError(`官方指令退出码 ${code}${stderr.trim() ? `：${stderr.trim().slice(0, 1000)}` : ''}`, { code: 'AI_CLI_MODEL_DISCOVERY_FAILED', statusCode: 502 })); return; }
        const models = [...new Set(stdout.split(/\r?\n/).map(value => reportedModel(value.trim())).filter(Boolean))].slice(0, 2048);
        resolve({ schemaVersion: AI_CLI_API_VERSION, toolId, command: adapter.modelArgs.join(' '), models, stdout, executedAt: new Date(now()).toISOString(), truncated });
      };
      const timer = setTimeout(() => { child.kill(); finish(new AiCliRequestError('官方模型清单指令执行超时', { code: 'AI_CLI_MODEL_DISCOVERY_TIMEOUT', statusCode: 504 })); }, TOOL_PROBE_TIMEOUT_MS);
      child.stdout.on('data', chunk => { stdout = append(stdout, chunk); });
      child.stderr.on('data', chunk => { stderr = append(stderr, chunk); });
      child.on('error', error => finish(new AiCliRequestError(`官方模型清单指令无法启动：${error.message}`, { code: 'AI_CLI_MODEL_DISCOVERY_START_FAILED', statusCode: 502 })));
      child.on('close', code => finish(null, code));
    });
  };
  const inspectOfficialAuth = async toolId => {
    if (!detectedTools) await detectTools();
    const tool = detectedTools.find(item => item.id === toolId && item.available), adapter = adapters.find(item => item.id === toolId);
    if (!tool || !adapter) throw new AiCliRequestError('AI CLI 工具不可用', { code: 'AI_CLI_TOOL_MISSING', statusCode: 404 });
    if (!Array.isArray(adapter.authStatusArgs)) throw new AiCliRequestError(`${adapter.name} 未提供官方认证状态指令`, { code: 'AI_CLI_AUTH_UNSUPPORTED', statusCode: 400 });
    return await new Promise((resolve, reject) => {
      const child = spawnCli(processSpawner, tool.executable, adapter.authStatusArgs, { windowsHide: true, shell: false, env: { ...process.env, NO_COLOR: '1' } }, platform);
      let stdout = '', stderr = '', settled = false;
      const append = (current, chunk) => `${current}${chunk.toString()}`.slice(0, 64 * 1024);
      const finish = (error, code) => {
        if (settled) return; settled = true; clearTimeout(timer);
        if (error) { reject(error); return; }
        resolve({ schemaVersion: AI_CLI_API_VERSION, toolId, command: adapter.authStatusArgs.join(' '), stdout: visibleOfficialOutput(stdout || stderr), exitCode: code, executedAt: new Date(now()).toISOString() });
      };
      const timer = setTimeout(() => { child.kill(); finish(new AiCliRequestError('官方认证状态指令执行超时', { code: 'AI_CLI_AUTH_STATUS_TIMEOUT', statusCode: 504 })); }, TOOL_PROBE_TIMEOUT_MS);
      child.stdout.on('data', chunk => { stdout = append(stdout, chunk); }); child.stderr.on('data', chunk => { stderr = append(stderr, chunk); });
      child.on('error', error => finish(new AiCliRequestError(`官方认证状态指令无法启动：${error.message}`, { code: 'AI_CLI_AUTH_STATUS_START_FAILED', statusCode: 502 })));
      child.on('close', code => finish(null, code));
    });
  };
  const launchOfficialAuth = async toolId => {
    if (!detectedTools) await detectTools();
    const tool = detectedTools.find(item => item.id === toolId && item.available), adapter = adapters.find(item => item.id === toolId);
    if (!tool || !adapter) throw new AiCliRequestError('AI CLI 工具不可用', { code: 'AI_CLI_TOOL_MISSING', statusCode: 404 });
    if (!Array.isArray(adapter.authLoginArgs)) throw new AiCliRequestError(`${adapter.name} 未提供官方登录指令`, { code: 'AI_CLI_AUTH_UNSUPPORTED', statusCode: 400 });
    let child;
    if (platform === 'win32') child = processSpawner(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'start', `${adapter.name} official login`, process.env.ComSpec || 'cmd.exe', '/k', tool.executable, ...adapter.authLoginArgs], { windowsHide: false, shell: false, detached: true, stdio: 'ignore' });
    else if (platform === 'darwin') child = processSpawner('open', ['-a', 'Terminal', tool.executable, '--args', ...adapter.authLoginArgs], { windowsHide: false, shell: false, detached: true, stdio: 'ignore' });
    else child = processSpawner('x-terminal-emulator', ['-e', tool.executable, ...adapter.authLoginArgs], { windowsHide: false, shell: false, detached: true, stdio: 'ignore' });
    child.unref?.();
    return { schemaVersion: AI_CLI_API_VERSION, toolId, command: adapter.authLoginArgs.join(' '), launchedAt: new Date(now()).toISOString() };
  };
  const configureCredential = async (toolId, input) => {
    await ensureCredentialsLoaded();
    const adapter = adapters.find(item => item.id === toolId);
    if (!adapter) throw new AiCliRequestError('AI CLI 工具不存在', { code: 'AI_CLI_TOOL_MISSING', statusCode: 404 });
    const providers = adapter.credentialProviders || [], providerId = typeof input?.providerId === 'string' ? input.providerId : providers.length === 1 ? providers[0]?.id : '';
    const provider = providers.find(item => item.id === providerId);
    if (!provider) throw new AiCliRequestError('请选择此 CLI 支持的凭据供应商', { code: 'AI_CLI_CREDENTIAL_PROVIDER_INVALID', statusCode: 400 });
    const apiKey = typeof input?.apiKey === 'string' ? input.apiKey.trim() : '';
    if (apiKey.length > AI_CLI_API_KEY_MAX_CHARS || /[\0\r\n]/.test(apiKey)) throw new AiCliRequestError('API Key 格式无效或超过 4096 字符', { code: 'AI_CLI_CREDENTIAL_INVALID', statusCode: 400 });
    const runtimeKey = `${toolId}:${provider.id}`;
    if (apiKey) runtimeCredentials.set(runtimeKey, apiKey); else runtimeCredentials.delete(runtimeKey);
    await credentialStore?.save(runtimeCredentials);
    detectedTools = null;
    return { schemaVersion: AI_CLI_API_VERSION, toolId, providerId: provider.id, credential: credentialStatus(adapter) };
  };
  const createSession = async ({ toolId, directorySelectionId, projectBindingId, additionalProjectBindingIds, sourceSessionId, model: requestedModel }) => {
    prune(); const source = typeof sourceSessionId === 'string' && sourceSessionId ? sessions.get(sourceSessionId) : null;
    if (!detectedTools) await detectTools();
    let tool = detectedTools.find(item => item.id === toolId && item.available);
    const adapter = adapters.find(item => item.id === toolId);
    // A CLI can be temporarily unavailable while a freshly restarted desktop
    // environment is still restoring PATH or its command shim. A connection
    // retry must refresh that stale negative probe instead of reusing it until
    // another page happens to request the tools list.
    if (adapter && !tool) {
      await detectTools();
      tool = detectedTools.find(item => item.id === toolId && item.available);
    }
    if (!tool || !adapter) throw new AiCliRequestError('Selected AI CLI is unavailable; rescan local AI CLI tools and verify the command is available to Local Agent', { code: 'AI_CLI_TOOL_MISSING', statusCode: 404 });
    if (sourceSessionId && !source) throw new Error('Source AI CLI session is missing or expired');
    if (source && running.has(source.id)) throw new Error('Source AI CLI session is busy');
    const authorizedPath = source ? source.cwd : projectBindingId && resolveProjectBinding ? (await resolveProjectBinding(projectBindingId)).path : getDirectorySelection(directorySelectionId, 'directory').path;
    const cwd = source ? source.cwd : await realpath(authorizedPath), info = await stat(cwd); if (!info.isDirectory()) throw new Error('Authorized project directory is unavailable');
    let additionalCwds = source ? [...source.additionalCwds] : Array();
    if (!source) {
      const additionalIds = normalizeAdditionalBindingIds(additionalProjectBindingIds);
      if (additionalIds.length && !resolveProjectBinding) throw new Error('Persistent project bindings are unavailable for additional AI CLI directories');
      const resolved = await Promise.all(additionalIds.map(async id => realpath((await resolveProjectBinding(id)).path)));
      const primaryKey = platform === 'win32' ? cwd.toLocaleLowerCase() : cwd, seen = new Set([primaryKey]);
      additionalCwds = Array();
      for (const path of resolved) {
        await assertAdditionalDirectory(path);
        const key = platform === 'win32' ? path.toLocaleLowerCase() : path;
        if (seen.has(key)) continue;
        seen.add(key); additionalCwds.push(path);
      }
    }
    if (additionalCwds.length && adapter.supportsAdditionalDirectories === false) throw new AiCliRequestError(`${adapter.name} does not support additional project directories; connect it to one primary project directory`, { code: 'AI_CLI_ADDITIONAL_DIRECTORIES_UNSUPPORTED', statusCode: 400 });
    const constraintsPath = await resolveMergedConstraintPath(cwd, Boolean(source?.constraintsPath));
    const timestamp = now(), session = { id: randomUUID(), toolId, toolName: tool.name, model: normalizeModel(requestedModel), executable: tool.executable, adapter, cwd, additionalCwds, constraintsPath, vendorSessionId: '', accessMode: 'workspace-write', createdAt: new Date(timestamp).toISOString(), updatedAt: new Date(timestamp).toISOString(), expiresAt: timestamp + SESSION_TTL_MS, turnCount: 0 };
    reserveSessionSlot();
    sessions.set(session.id, session); return publicSession(session);
  };
  const sendMessage = async (id, promptValue, requestedIdleTimeoutMs, requestedAccessMode, imageValue) => {
    prune(); const session = sessions.get(id); if (!session) throw new AiCliRequestError('AI CLI session is missing or expired', { code: 'AI_CLI_SESSION_MISSING', statusCode: 404 }); if (running.has(id)) throw new Error('AI CLI session already has a running request');
    const prompt = typeof promptValue === 'string' ? promptValue.trim() : '';
    if (!prompt) throw new AiCliRequestError('请输入至少 1 个非空白字符', { code: 'AI_CLI_PROMPT_EMPTY', statusCode: 400 });
    if (/\0/.test(prompt)) throw new AiCliRequestError('任务内容包含不受支持的空字符，请移除后重试', { code: 'AI_CLI_PROMPT_INVALID_CHARACTER', statusCode: 400 });
    const imageAttachments = await prepareAiCliImages(session.cwd, imageValue);
    if (session.constraintsPath) session.constraintsPath = await resolveMergedConstraintPath(session.cwd, true);
    for (const path of session.additionalCwds) await assertAdditionalDirectory(path);
    const constraintPrompt = session.constraintsPath && session.turnCount === 0
      ? `${mergedConstraintPromptPrefix}\n\n用户任务：\n`
      : '';
    const additionalPathPrompt = session.additionalCwds.length
      ? `已授权的其他项目路径（必须优先直接读取这些绝对路径，不要扫描电脑盘符或其他目录）：\n${session.additionalCwds.map(path => `- ${path}`).join('\n')}\n\n`
      : '';
    const effectivePrompt = `${constraintPrompt}${additionalPathPrompt}${prompt}${imageAttachments.prompt}${promptGuidance(prompt)}`;
    const effectiveIdleTimeoutMs = requestedIdleTimeoutMs === undefined ? idleTimeoutMs : Number(requestedIdleTimeoutMs);
    if (!Number.isInteger(effectiveIdleTimeoutMs) || effectiveIdleTimeoutMs < MIN_AI_CLI_IDLE_TIMEOUT_MS || effectiveIdleTimeoutMs > MAX_AI_CLI_IDLE_TIMEOUT_MS) throw new Error(`AI CLI idle timeout must be ${MIN_AI_CLI_IDLE_TIMEOUT_MS}-${MAX_AI_CLI_IDLE_TIMEOUT_MS} ms`);
    session.accessMode = normalizeAccessMode(requestedAccessMode ?? session.accessMode);
    return await new Promise((resolve, reject) => {
      let child;
      try { const credentialEnvironment = { ...process.env }; for (const provider of session.adapter.credentialProviders || []) { const credential = runtimeCredentials.get(`${session.toolId}:${provider.id}`); if (credential) credentialEnvironment[provider.environmentVariable] = credential; } child = spawnCli(processSpawner, session.executable, resolveAiCliArgs(session.adapter, session, effectivePrompt), { cwd: session.cwd, windowsHide: true, shell: false, env: credentialEnvironment }, platform); }
      catch (error) { void imageAttachments.cleanup(); reject(new AiCliRequestError(`AI CLI could not be started: ${error.message}`, { code: 'AI_CLI_START_FAILED', statusCode: 502 })); return; }
      const startedAt = new Date(now()).toISOString();
      const execution = { child, stopReason: '', phase: 'AI CLI 已启动，等待首个输出', startedAt, lastOutputAt: '', outputBytes: 0, preview: '' };
      running.set(id, execution); let stdout = '', stderr = '', outputBytes = 0, capturedOutputBytes = 0, settled = false, activityBuffer = '', discardingJsonlLine = false;
      let idleTimer;
      const finish = async (error, code, signal) => { if (settled) return; settled = true; cancelTimeout(idleTimer); if (error || code !== 0) running.delete(id); if (error) { reject(error instanceof AiCliRequestError ? error : new AiCliRequestError(`AI CLI could not be started: ${error.message}`, { code: 'AI_CLI_START_FAILED', statusCode: 502 })); return; } const diagnostic = structuredCliDiagnostic(stdout) || stderr.trim().slice(0, 1000); if (code === null) { if (execution.stopReason) { reject(new AiCliRequestError(execution.stopReason === 'cancelled' ? 'AI CLI request was cancelled' : 'AI CLI session was closed', { code: execution.stopReason === 'cancelled' ? 'AI_CLI_CANCELLED' : 'AI_CLI_SESSION_CLOSED', statusCode: 409 })); return; } reject(new AiCliRequestError(`AI CLI process was terminated${signal ? ` by ${signal}` : ' before returning an exit code'}${diagnostic ? `: ${diagnostic}` : ''}`, { code: 'AI_CLI_TERMINATED', statusCode: 502 })); return; } if (code !== 0) { reject(new AiCliRequestError(`AI CLI exited with code ${code}${diagnostic ? `: ${diagnostic}` : ''}`, { code: 'AI_CLI_EXITED', statusCode: 502 })); return; } try { const result = session.adapter.parse(stdout); if (!result.content) throw new Error('AI CLI returned no assistant message'); const message = { role: 'assistant', content: result.content.slice(0, MAX_OUTPUT_BYTES) }; session.vendorSessionId = result.vendorSessionId || session.vendorSessionId;
        const observed = result.actualModel || (await session.adapter.readTurnModel?.(session.vendorSessionId, { createdAt: session.createdAt, startedAt }).catch(() => ''));
        session.actualModel = reportedModel(observed);
        running.delete(id);
        session.turnCount += 1; session.lastMessage = message; session.updatedAt = new Date(now()).toISOString(); session.expiresAt = now() + SESSION_TTL_MS; resolve({ schemaVersion: AI_CLI_API_VERSION, session: publicSession(session), message }); } catch (parseError) { running.delete(id); reject(new AiCliRequestError(`AI CLI output could not be parsed: ${parseError.message}`, { code: 'AI_CLI_INVALID_OUTPUT', statusCode: 502 })); } };
      const armIdleTimer = () => { cancelTimeout(idleTimer); idleTimer = scheduleTimeout(() => { finish(new AiCliRequestError(`AI CLI produced no output for ${Math.ceil(effectiveIdleTimeoutMs / 60_000)} minute(s); the session remains available and the idle timeout can be adjusted`, { code: 'AI_CLI_TIMEOUT', statusCode: 504 })); child.kill(); }, effectiveIdleTimeoutMs); };
      const updateActivity = text => {
        activityBuffer += text;
        const lines = activityBuffer.split(/\r?\n/); activityBuffer = lines.pop() || '';
        for (const line of lines) try { const event = JSON.parse(line); execution.phase = session.adapter.activityPhase?.(event) || codexActivityPhase(event) || execution.phase; } catch { /* non-JSON CLI output */ }
      };
      const capture = text => {
        const byteLength = Buffer.byteLength(text);
        if (capturedOutputBytes + byteLength > MAX_OUTPUT_BYTES) { finish(new AiCliRequestError(`AI CLI retained output exceeded ${MAX_OUTPUT_BYTES} bytes`, { code: 'AI_CLI_OUTPUT_LIMIT', statusCode: 502 })); child.kill(); return false; }
        capturedOutputBytes += byteLength; stdout += text; return true;
      };
      const captureJsonl = text => {
        if (discardingJsonlLine) {
          const newline = text.indexOf('\n');
          if (newline < 0) return true;
          text = text.slice(newline + 1); discardingJsonlLine = false;
        }
        activityBuffer += text;
        let newline;
        while ((newline = activityBuffer.indexOf('\n')) >= 0) {
          const rawLine = activityBuffer.slice(0, newline + 1), line = rawLine.replace(/\r?\n$/, ''); activityBuffer = activityBuffer.slice(newline + 1);
          try { const event = JSON.parse(line); execution.phase = session.adapter.activityPhase?.(event) || codexActivityPhase(event) || execution.phase; const preview = session.adapter.previewEvent?.(event); if (preview) execution.preview = String(preview).slice(-MAX_LIVE_PREVIEW_CHARS); if (session.adapter.retainOutputEvent(event) && !capture(rawLine)) return false; } catch { /* ignore non-JSON CLI output */ }
        }
        if (Buffer.byteLength(activityBuffer) > MAX_OUTPUT_BYTES) { activityBuffer = ''; discardingJsonlLine = true; }
        return true;
      };
      const append = target => chunk => {
        const byteLength = Buffer.byteLength(chunk); outputBytes += byteLength; execution.outputBytes = outputBytes; execution.lastOutputAt = new Date(now()).toISOString(); const text = chunk.toString();
        let accepted = true;
        if (target === 'stdout') { if (session.adapter.outputFormat === 'jsonl') accepted = captureJsonl(text); else { updateActivity(text); accepted = capture(text); if (accepted) { const preview = session.adapter.previewOutput?.(stdout); if (preview) execution.preview = String(preview).slice(-MAX_LIVE_PREVIEW_CHARS); } } }
        else { stderr = `${stderr}${text}`.slice(-MAX_OUTPUT_BYTES); if (execution.phase === 'AI CLI 已启动，等待首个输出') execution.phase = 'AI CLI 正在准备运行环境'; }
        if (!accepted) return;
        armIdleTimer();
      };
      child.stdout.on('data', append('stdout')); child.stderr.on('data', append('stderr')); child.on('error', error => { void imageAttachments.cleanup(); void finish(error); }); child.on('close', (code, signal) => { void imageAttachments.cleanup(); void finish(null, code, signal); }); armIdleTimer();
      if (session.adapter.promptTransport === 'argument') child.stdin.end(); else child.stdin.end(effectivePrompt, 'utf8');
    });
  };
  const copyFileToWorkspace = async (id, value = {}) => {
    prune(); const session = sessions.get(id);
    if (!session) throw new AiCliRequestError('AI CLI session is missing or expired', { code: 'AI_CLI_SESSION_MISSING', statusCode: 404 });
    if (session.accessMode === 'read-only') throw new AiCliRequestError('当前会话是只读模式，不能复制文件', { code: 'AI_CLI_WORKSPACE_READ_ONLY', statusCode: 403 });
    const fileName = typeof value.fileName === 'string' ? basename(value.fileName).trim() : '';
    const targetPath = typeof value.targetPath === 'string' && value.targetPath.trim() ? value.targetPath.trim() : fileName;
    const encoded = typeof value.data === 'string' ? value.data : '';
    if (!fileName || fileName.length > 240 || /[\0\r\n]/.test(fileName)) throw new AiCliRequestError('文件名无效', { code: 'AI_CLI_FILE_NAME_INVALID', statusCode: 400 });
    if (!/^data:application\/octet-stream;base64,[A-Za-z0-9+/=\s]+$/.test(encoded)) throw new AiCliRequestError('文件内容格式无效', { code: 'AI_CLI_FILE_INVALID', statusCode: 400 });
    const bytes = Buffer.from(encoded.slice(encoded.indexOf(',') + 1).replace(/\s/g, ''), 'base64');
    if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw new AiCliRequestError('单个文件必须大于 0 且不超过 10 MiB', { code: 'AI_CLI_FILE_LIMIT', statusCode: 400 });
    const root = resolve(session.cwd), target = resolve(root, targetPath.replace(/[\\/]+/g, '/')), rel = relative(root, target);
    if (!rel || rel.startsWith('..') || resolve(root, rel) !== target) throw new AiCliRequestError('目标路径必须位于当前工程目录内', { code: 'AI_CLI_FILE_OUTSIDE_WORKSPACE', statusCode: 400 });
    await mkdir(join(target, '..'), { recursive: true }); await writeFile(target, bytes, { flag: 'wx' }).catch(error => { if (error.code === 'EEXIST') throw new AiCliRequestError('工程内已存在同名文件，请更换目标路径', { code: 'AI_CLI_FILE_EXISTS', statusCode: 409 }); throw error; });
    session.updatedAt = new Date(now()).toISOString(); session.expiresAt = now() + SESSION_TTL_MS;
    return { schemaVersion: AI_CLI_API_VERSION, fileName, relativePath: rel.replace(/\\/g, '/'), bytes: bytes.length };
  };
  return { detectTools, discoverModels, inspectOfficialAuth, launchOfficialAuth, configureCredential, createSession, getSession: id => sessions.get(id), publicSession, sendMessage, copyFileToWorkspace, cancel(id) { const execution = running.get(id); if (!execution) return false; execution.stopReason = 'cancelled'; execution.child.kill(); return true; }, close(id) { const execution = running.get(id); if (execution) { execution.stopReason = 'closed'; execution.child.kill(); } return sessions.delete(id); } };
}

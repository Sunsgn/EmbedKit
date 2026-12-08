import { randomUUID } from 'crypto';
import { spawn } from 'child_process';
import { access, realpath, stat } from 'fs/promises';
import { delimiter, join } from 'path';

export const AI_CLI_API_VERSION = 1;
const MAX_PROMPT_CHARS = 16_000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_SESSIONS = 8;
const SESSION_TTL_MS = 30 * 60 * 1000;
const TOOL_PROBE_TIMEOUT_MS = 10_000;
export const DEFAULT_AI_CLI_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
export const MIN_AI_CLI_IDLE_TIMEOUT_MS = 60 * 1000;
export const MAX_AI_CLI_IDLE_TIMEOUT_MS = 60 * 60 * 1000;
const configuredDefaultIdleTimeoutMs = () => process.env.EMBEDKIT_AI_CLI_IDLE_TIMEOUT_MS === undefined ? DEFAULT_AI_CLI_IDLE_TIMEOUT_MS : Number(process.env.EMBEDKIT_AI_CLI_IDLE_TIMEOUT_MS);
const AI_CLI_ACCESS_MODES = new Set(['read-only', 'workspace-write']);
const normalizeAccessMode = value => { const mode = value ?? 'read-only'; if (!AI_CLI_ACCESS_MODES.has(mode)) throw new Error('AI CLI access mode must be read-only or workspace-write'); return mode; };

export class AiCliRequestError extends Error {
  constructor(message, { code, statusCode, recoverable = true } = {}) {
    super(message); this.name = 'AiCliRequestError'; this.code = code; this.statusCode = statusCode; this.recoverable = recoverable;
  }
}

const pathDirectories = () => String(process.env.PATH || '').split(delimiter).filter(Boolean);
const windowsCandidates = {
  codex: directory => [
    join(directory, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe'),
    join(directory, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-arm64', 'vendor', 'aarch64-pc-windows-msvc', 'bin', 'codex.exe'),
  ],
  claude: directory => [join(directory, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')],
};

async function firstExecutable(candidates) {
  for (const candidate of candidates) try { await access(candidate); return candidate; } catch { /* continue */ }
  return '';
}

export const defaultAiCliAdapters = [
  {
    id: 'codex', name: 'Codex CLI', versionArgs: ['--version'],
    resolve: platform => platform === 'win32' ? firstExecutable(pathDirectories().flatMap(windowsCandidates.codex)) : Promise.resolve('codex'),
    args: session => session.vendorSessionId
      ? ['exec', 'resume', '-c', `sandbox_mode="${session.accessMode}"`, '-c', 'approval_policy="never"', '--json', '--skip-git-repo-check', session.vendorSessionId, '-']
      : ['exec', '-c', 'approval_policy="never"', '--json', '--sandbox', session.accessMode, '--skip-git-repo-check', '-C', session.cwd, '-'],
    parse(output) {
      let vendorSessionId = '', content = '';
      for (const line of output.split(/\r?\n/)) try { const event = JSON.parse(line); if (event.type === 'thread.started') vendorSessionId = event.thread_id || ''; if (event.type === 'item.completed' && event.item?.type === 'agent_message') content = event.item.text || content; } catch { /* ignore non-JSON diagnostics */ }
      return { vendorSessionId, content };
    },
  },
  {
    id: 'claude', name: 'Claude Code CLI', versionArgs: ['--version'],
    resolve: platform => platform === 'win32' ? firstExecutable(pathDirectories().flatMap(windowsCandidates.claude)) : Promise.resolve('claude'),
    args: session => ['-p', '--output-format', 'json', '--permission-mode', session.accessMode === 'workspace-write' ? 'acceptEdits' : 'plan', '--permission-prompts', 'none', ...(session.vendorSessionId ? ['--resume', session.vendorSessionId] : [])],
    parse(output) { const value = JSON.parse(output.trim()); return { vendorSessionId: value.session_id || '', content: value.result || '' }; },
  },
];

export function createAiCliService({ getDirectorySelection, resolveProjectBinding, adapters = defaultAiCliAdapters, processSpawner = spawn, platform = process.platform, now = Date.now, idleTimeoutMs = configuredDefaultIdleTimeoutMs(), scheduleTimeout = setTimeout, cancelTimeout = clearTimeout } = {}) {
  if (!Number.isInteger(idleTimeoutMs) || idleTimeoutMs < MIN_AI_CLI_IDLE_TIMEOUT_MS || idleTimeoutMs > MAX_AI_CLI_IDLE_TIMEOUT_MS) throw new Error(`AI CLI idle timeout must be ${MIN_AI_CLI_IDLE_TIMEOUT_MS}-${MAX_AI_CLI_IDLE_TIMEOUT_MS} ms`);
  const sessions = new Map(), running = new Map();
  let detectedTools = null;
  const publicSession = session => ({ id: session.id, toolId: session.toolId, toolName: session.toolName, state: running.has(session.id) ? 'running' : 'ready', createdAt: session.createdAt, updatedAt: session.updatedAt, expiresAt: new Date(session.expiresAt).toISOString(), turnCount: session.turnCount, accessMode: session.accessMode });
  const prune = () => { const timestamp = now(); for (const [id, session] of sessions) if (session.expiresAt <= timestamp && !running.has(id)) sessions.delete(id); };
  const detectTools = async () => {
    const results = await Promise.all(adapters.map(async adapter => {
      const executable = await adapter.resolve(platform);
      if (!executable) return { id: adapter.id, name: adapter.name, available: false, version: '' };
      return await new Promise(resolve => {
        const child = processSpawner(executable, adapter.versionArgs, { windowsHide: true, shell: false }); let output = '', settled = false;
        const finish = available => { if (settled) return; settled = true; clearTimeout(timer); resolve({ id: adapter.id, name: adapter.name, available, version: available ? output.trim().slice(0, 200) : '', executable: available ? executable : '' }); };
        const append = chunk => { output += chunk.toString().slice(0, 500 - output.length); };
        const timer = setTimeout(() => { child.kill(); finish(false); }, TOOL_PROBE_TIMEOUT_MS); child.stdout.on('data', append); child.stderr.on('data', append); child.on('error', () => finish(false)); child.on('close', code => finish(code === 0));
      });
    }));
    detectedTools = results; return { schemaVersion: AI_CLI_API_VERSION, tools: results.map(({ executable: _executable, ...safe }) => safe) };
  };
  const createSession = async ({ toolId, directorySelectionId, projectBindingId, sourceSessionId }) => {
    prune(); const source = typeof sourceSessionId === 'string' && sourceSessionId ? sessions.get(sourceSessionId) : null;
    if (!source && sessions.size >= MAX_SESSIONS) throw new Error(`At most ${MAX_SESSIONS} AI CLI sessions are retained`);
    if (!detectedTools) await detectTools();
    const tool = detectedTools.find(item => item.id === toolId && item.available), adapter = adapters.find(item => item.id === toolId);
    if (!tool || !adapter) throw new Error('Selected AI CLI is unavailable');
    if (sourceSessionId && !source) throw new Error('Source AI CLI session is missing or expired');
    if (source && running.has(source.id)) throw new Error('Source AI CLI session is busy');
    const authorizedPath = source ? source.cwd : projectBindingId && resolveProjectBinding ? (await resolveProjectBinding(projectBindingId)).path : getDirectorySelection(directorySelectionId, 'directory').path;
    const cwd = source ? source.cwd : await realpath(authorizedPath), info = await stat(cwd); if (!info.isDirectory()) throw new Error('Authorized project directory is unavailable');
    const timestamp = now(), session = { id: randomUUID(), toolId, toolName: tool.name, executable: tool.executable, adapter, cwd, vendorSessionId: '', accessMode: 'read-only', createdAt: new Date(timestamp).toISOString(), updatedAt: new Date(timestamp).toISOString(), expiresAt: timestamp + SESSION_TTL_MS, turnCount: 0 };
    sessions.set(session.id, session); return publicSession(session);
  };
  const sendMessage = async (id, promptValue, requestedIdleTimeoutMs, requestedAccessMode) => {
    prune(); const session = sessions.get(id); if (!session) throw new Error('AI CLI session is missing or expired'); if (running.has(id)) throw new Error('AI CLI session already has a running request');
    const prompt = typeof promptValue === 'string' ? promptValue.trim() : ''; if (!prompt || prompt.length > MAX_PROMPT_CHARS || /\0/.test(prompt)) throw new Error(`Prompt must contain 1-${MAX_PROMPT_CHARS} characters`);
    const effectiveIdleTimeoutMs = requestedIdleTimeoutMs === undefined ? idleTimeoutMs : Number(requestedIdleTimeoutMs);
    if (!Number.isInteger(effectiveIdleTimeoutMs) || effectiveIdleTimeoutMs < MIN_AI_CLI_IDLE_TIMEOUT_MS || effectiveIdleTimeoutMs > MAX_AI_CLI_IDLE_TIMEOUT_MS) throw new Error(`AI CLI idle timeout must be ${MIN_AI_CLI_IDLE_TIMEOUT_MS}-${MAX_AI_CLI_IDLE_TIMEOUT_MS} ms`);
    session.accessMode = normalizeAccessMode(requestedAccessMode ?? session.accessMode);
    return await new Promise((resolve, reject) => {
      const child = processSpawner(session.executable, session.adapter.args(session), { cwd: session.cwd, windowsHide: true, shell: false, env: process.env }); running.set(id, child); let stdout = '', stderr = '', outputBytes = 0, settled = false;
      let idleTimer;
      const finish = (error, code) => { if (settled) return; settled = true; cancelTimeout(idleTimer); running.delete(id); if (error) { reject(error); return; } if (code !== 0) { reject(new Error((stderr || `AI CLI exited with code ${code}`).slice(0, 1000))); return; } try { const result = session.adapter.parse(stdout); if (!result.content) throw new Error('AI CLI returned no assistant message'); session.vendorSessionId = result.vendorSessionId || session.vendorSessionId; session.turnCount += 1; session.updatedAt = new Date(now()).toISOString(); session.expiresAt = now() + SESSION_TTL_MS; resolve({ schemaVersion: AI_CLI_API_VERSION, session: publicSession(session), message: { role: 'assistant', content: result.content.slice(0, MAX_OUTPUT_BYTES) } }); } catch (parseError) { reject(new Error(`AI CLI output could not be parsed: ${parseError.message}`)); } };
      const armIdleTimer = () => { cancelTimeout(idleTimer); idleTimer = scheduleTimeout(() => { finish(new AiCliRequestError(`AI CLI produced no output for ${Math.ceil(effectiveIdleTimeoutMs / 60_000)} minute(s); the session remains available and the idle timeout can be adjusted`, { code: 'AI_CLI_TIMEOUT', statusCode: 504 })); child.kill(); }, effectiveIdleTimeoutMs); };
      const append = target => chunk => { const byteLength = Buffer.byteLength(chunk); if (outputBytes + byteLength > MAX_OUTPUT_BYTES) { finish(new Error(`AI CLI output exceeded ${MAX_OUTPUT_BYTES} bytes`)); child.kill(); return; } outputBytes += byteLength; if (target === 'stdout') stdout += chunk.toString(); else stderr += chunk.toString(); armIdleTimer(); };
      child.stdout.on('data', append('stdout')); child.stderr.on('data', append('stderr')); child.on('error', error => finish(error)); child.on('close', code => finish(null, code)); armIdleTimer(); child.stdin.end(prompt, 'utf8');
    });
  };
  return { detectTools, createSession, getSession: id => sessions.get(id), publicSession, sendMessage, cancel(id) { const child = running.get(id); if (!child) return false; child.kill(); running.delete(id); return true; }, close(id) { const child = running.get(id); if (child) child.kill(); running.delete(id); return sessions.delete(id); } };
}

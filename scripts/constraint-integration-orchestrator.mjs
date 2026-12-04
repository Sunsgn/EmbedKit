#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const EXIT = Object.freeze({ passed: 0, internal: 1, humanGate: 2, taskFailed: 3, incompatible: 4, corrupted: 5 });
const PLAN_SCHEMA = 'embedkit.constraint-integration-execution-plan';
const STATE_SCHEMA = 'embedkit.constraint-integration-state';
const FORBIDDEN_SEGMENTS = new Set(['.git', '.work', '.worktrees', 'node_modules', 'dist']);
const MAX_INPUT_FILES = 5000;
const MAX_INPUT_BYTES = 64 * 1024 * 1024;

const sha256 = value => createHash('sha256').update(value).digest('hex');
const now = () => new Date().toISOString();

export function validateRelativePath(value, { allowTree = false } = {}) {
  if (typeof value !== 'string' || !value || value.length > 240 || isAbsolute(value) || /^[A-Za-z]:/.test(value)) throw new Error(`unsafe relative path: ${value}`);
  const normalized = value.replaceAll('\\', '/');
  const tree = allowTree && normalized.endsWith('/**');
  const path = tree ? normalized.slice(0, -3) : normalized;
  const segments = path.split('/');
  if (!path || segments.some(item => !item || item === '.' && segments.length > 1 || item === '..') || segments.some(item => FORBIDDEN_SEGMENTS.has(item))) throw new Error(`unsafe relative path: ${value}`);
  if (/[*?\[\]]/.test(path)) throw new Error(`unsupported path pattern: ${value}`);
  return { path, tree };
}

function assertUnique(values, label) {
  if (new Set(values).size !== values.length) throw new Error(`${label} contains duplicates`);
}

export function validateExecutionPlan(plan) {
  if (!plan || plan.schema !== PLAN_SCHEMA || plan.version !== 1 || !Array.isArray(plan.tasks) || plan.tasks.length < 1 || plan.tasks.length > 128) throw new Error('unsupported execution plan');
  const ids = plan.tasks.map(task => task.id);
  assertUnique(ids, 'task ids');
  const known = new Set(ids);
  for (const task of plan.tasks) {
    if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(task.id) || !Number.isInteger(task.phase) || task.phase < 0 || task.phase > 5) throw new Error(`invalid task identity: ${task.id}`);
    if (!Array.isArray(task.requirementIds) || !task.requirementIds.length || task.requirementIds.some(id => !/^CH-[A-Z]+-[0-9]{2}$/.test(id))) throw new Error(`invalid requirements: ${task.id}`);
    for (const dependency of task.dependsOn ?? []) if (!known.has(dependency) || dependency === task.id) throw new Error(`invalid dependency ${dependency} for ${task.id}`);
    if (!['read-only-parallel', 'write-serial'].includes(task.executionMode)) throw new Error(`invalid execution mode: ${task.id}`);
    for (const value of task.inputGlobs ?? []) validateRelativePath(value, { allowTree: true });
    for (const value of task.writeAllowlist ?? []) validateRelativePath(value, { allowTree: true });
    for (const value of task.expectedArtifacts ?? []) validateRelativePath(value);
    if (!Array.isArray(task.commands) || !task.commands.length) throw new Error(`task has no commands: ${task.id}`);
    for (const command of task.commands) {
      if (!Array.isArray(command.argv) || !command.argv.length || command.argv.some(item => typeof item !== 'string' || !item || /[\r\n\0]/.test(item))) throw new Error(`invalid argv: ${task.id}`);
      if (command.argv[0] !== 'node') throw new Error(`unreviewed executable: ${command.argv[0]}`);
      validateRelativePath(command.workingDirectory);
      if (!Number.isInteger(command.timeoutMs) || command.timeoutMs < 1000 || command.timeoutMs > 1800000) throw new Error(`invalid timeout: ${task.id}`);
      if (!['deny', 'human-gate', 'ci-only'].includes(command.networkPolicy)) throw new Error(`invalid network policy: ${task.id}`);
      if (!Array.isArray(command.expectedExitCodes) || !command.expectedExitCodes.length) throw new Error(`missing exit codes: ${task.id}`);
    }
  }
  const visit = (id, trail = new Set()) => {
    if (trail.has(id)) throw new Error(`dependency cycle at ${id}`);
    const next = new Set(trail); next.add(id);
    const task = plan.tasks.find(item => item.id === id);
    for (const dependency of task.dependsOn ?? []) visit(dependency, next);
  };
  ids.forEach(id => visit(id));
  return plan;
}

function readJson(path, label) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch (error) { throw Object.assign(new Error(`${label} is damaged: ${error.message}`), { code: 'STATE_CORRUPTED' }); }
}

function atomicJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  renameSync(temporary, path);
}

function repositoryFacts(repoRoot) {
  const git = (...args) => execFileSync('git', ['-c', `safe.directory=${repoRoot.replaceAll('\\', '/')}`, ...args], { cwd: repoRoot, encoding: 'utf8', windowsHide: true }).trim();
  const common = resolve(repoRoot, git('rev-parse', '--git-common-dir'));
  return { mainRoot: dirname(common), head: git('rev-parse', 'HEAD'), branch: git('branch', '--show-current') || 'detached' };
}

function collectPath(repoRoot, pattern, totals, output) {
  const { path, tree } = validateRelativePath(pattern, { allowTree: true });
  const target = resolve(repoRoot, path);
  if (relative(repoRoot, target).startsWith('..')) throw new Error(`path escaped repository: ${pattern}`);
  if (!existsSync(target)) { output.push({ path, missing: true }); return; }
  const info = lstatSync(target);
  if (info.isSymbolicLink()) throw new Error(`symbolic link input is not allowed: ${path}`);
  if (info.isDirectory()) {
    if (!tree) throw new Error(`directory input requires /**: ${path}`);
    for (const name of readdirSync(target).sort()) collectPath(repoRoot, `${path}/${name}${lstatSync(join(target, name)).isDirectory() ? '/**' : ''}`, totals, output);
    return;
  }
  totals.files += 1; totals.bytes += info.size;
  if (totals.files > MAX_INPUT_FILES || totals.bytes > MAX_INPUT_BYTES) throw new Error('task inputs exceed bounded hashing limits');
  output.push({ path, bytes: info.size, sha256: sha256(readFileSync(target)) });
}

export function taskInputDigest(repoRoot, task, planVersion = 1) {
  const files = [], totals = { files: 0, bytes: 0 };
  for (const pattern of task.inputGlobs) collectPath(repoRoot, pattern, totals, files);
  return { digest: sha256(JSON.stringify({ planVersion, task, files })), files: totals.files, bytes: totals.bytes };
}

function appendEvent(paths, state, type, detail = {}) {
  const event = { index: state.eventCount, at: now(), type, detail, previousHash: state.lastEventHash };
  event.hash = sha256(JSON.stringify(event));
  appendFileSync(paths.events, `${JSON.stringify(event)}\n`, 'utf8');
  state.eventCount += 1; state.lastEventHash = event.hash; state.updatedAt = event.at;
}

function validateEventStream(paths, state) {
  if (!existsSync(paths.events)) {
    if (state.eventCount === 0) return;
    throw Object.assign(new Error('event stream is missing'), { code: 'STATE_CORRUPTED' });
  }
  let raw = readFileSync(paths.events, 'utf8');
  if (raw && !raw.endsWith('\n')) {
    raw = raw.slice(0, raw.lastIndexOf('\n') + 1);
    writeFileSync(paths.events, raw, 'utf8');
  }
  const events = raw.trim() ? raw.trim().split('\n').map((line, index) => {
    try { return JSON.parse(line); } catch (error) { throw Object.assign(new Error(`event ${index} is damaged: ${error.message}`), { code: 'STATE_CORRUPTED' }); }
  }) : [];
  let previousHash = null;
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index], hash = event.hash;
    const candidate = { ...event }; delete candidate.hash;
    if (event.index !== index || event.previousHash !== previousHash || hash !== sha256(JSON.stringify(candidate))) throw Object.assign(new Error(`event hash chain is damaged at ${index}`), { code: 'STATE_CORRUPTED' });
    previousHash = hash;
  }
  if (events.length < state.eventCount) throw Object.assign(new Error('event stream is shorter than committed state'), { code: 'STATE_CORRUPTED' });
  const committed = events.slice(0, state.eventCount);
  const committedHash = committed.at(-1)?.hash ?? null;
  if (committedHash !== state.lastEventHash) throw Object.assign(new Error('event stream does not match committed state'), { code: 'STATE_CORRUPTED' });
  if (events.length > state.eventCount) writeFileSync(paths.events, committed.map(event => JSON.stringify(event)).join('\n') + (committed.length ? '\n' : ''), 'utf8');
}

function initialState(runId, plan, facts, repoRoot) {
  return { schema: STATE_SCHEMA, version: 1, orchestratorVersion: 1, runId, createdAt: now(), updatedAt: now(), baseCommit: facts.head, automationBranch: facts.branch, mainWorktree: facts.mainRoot, isolatedWorktree: repoRoot, planDigest: sha256(JSON.stringify(plan)), eventCount: 0, lastEventHash: null, tasks: Object.fromEntries(plan.tasks.map(task => [task.id, { status: 'pending', attempts: 0, inputDigest: null, evidence: [] }])) };
}

function pathsFor(stateRoot, runId) {
  const root = resolve(stateRoot, runId);
  return { root, state: join(root, 'state.json'), events: join(root, 'events.jsonl'), gates: join(root, 'gates'), diagnostics: join(root, 'diagnostics'), final: join(root, 'final') };
}

function latestRun(stateRoot) {
  if (!existsSync(stateRoot)) return null;
  return readdirSync(stateRoot, { withFileTypes: true }).filter(item => item.isDirectory() && existsSync(join(stateRoot, item.name, 'state.json'))).map(item => ({ id: item.name, time: statSync(join(stateRoot, item.name, 'state.json')).mtimeMs })).sort((a, b) => b.time - a.time)[0]?.id ?? null;
}

function readGate(paths, gateId) {
  const path = join(paths.gates, `${gateId}.json`);
  if (!existsSync(path)) return false;
  const gate = readJson(path, `gate ${gateId}`);
  return gate.schema === 'embedkit.constraint-integration-gate-decision' && gate.gateId === gateId && gate.decision === 'approved' && typeof gate.decidedAt === 'string';
}

function checkExpectedArtifacts(repoRoot, task) {
  let bytes = 0;
  for (const value of task.expectedArtifacts) {
    const { path } = validateRelativePath(value);
    const target = resolve(repoRoot, path);
    if (!existsSync(target) || lstatSync(target).isSymbolicLink() || !statSync(target).isFile()) throw new Error(`expected artifact missing or unsafe: ${path}`);
    bytes += statSync(target).size;
  }
  if (bytes > task.artifactBytesLimit) throw new Error(`artifacts exceed limit for ${task.id}`);
  return bytes;
}

function checkMainOverlap(mainRoot, task) {
  const paths = [...task.inputGlobs, ...task.writeAllowlist].map(value => validateRelativePath(value, { allowTree: true }).path);
  if (!paths.length) return [];
  const output = execFileSync('git', ['-c', `safe.directory=${mainRoot.replaceAll('\\', '/')}`, 'status', '--porcelain=v1', '--', ...paths], { cwd: mainRoot, encoding: 'utf8', windowsHide: true });
  return output.split(/\r?\n/).filter(Boolean);
}

function worktreeChanges(repoRoot) {
  const output = execFileSync('git', ['-c', `safe.directory=${repoRoot.replaceAll('\\', '/')}`, 'status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: repoRoot, encoding: 'utf8', windowsHide: true });
  const records = output.split('\0'); const paths = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]; if (!record) continue;
    const code = record.slice(0, 2), path = record.slice(3).replaceAll('\\', '/'); paths.push(path);
    if (/[RC]/.test(code) && records[index + 1]) paths.push(records[++index].replaceAll('\\', '/'));
  }
  return [...new Set(paths)].sort();
}

function allowedWrite(path, patterns) {
  return patterns.some(value => { const candidate = validateRelativePath(value, { allowTree: true }); return candidate.tree ? path === candidate.path || path.startsWith(`${candidate.path}/`) : path === candidate.path; });
}

function commandEnvironment(allowlist) {
  const environment = {};
  for (const name of allowlist ?? []) if (process.env[name] !== undefined && !/(TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL)/i.test(name)) environment[name] = process.env[name];
  return environment;
}

async function terminateTree(child) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    await new Promise(resolveDone => {
      const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
      killer.once('close', resolveDone); killer.once('error', resolveDone);
    });
  } else {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
  }
}

async function runCommand(repoRoot, command) {
  if (command.networkPolicy !== 'deny') throw new Error(`command requires unavailable network gate: ${command.networkPolicy}`);
  const cwd = resolve(repoRoot, validateRelativePath(command.workingDirectory).path);
  const executable = command.argv[0] === 'node' ? process.execPath : command.argv[0];
  return await new Promise(resolveDone => {
    const child = spawn(executable, command.argv.slice(1), { cwd, env: commandEnvironment(command.envAllowlist), shell: false, detached: process.platform !== 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = []; let bytes = 0, timedOut = false, settled = false;
    const capture = chunk => { if (bytes < 256 * 1024) { chunks.push(chunk.subarray(0, 256 * 1024 - bytes)); bytes += chunk.length; } };
    child.stdout.on('data', capture); child.stderr.on('data', capture);
    const timer = setTimeout(async () => { timedOut = true; await terminateTree(child); }, command.timeoutMs);
    const finish = (code, error = null) => { if (settled) return; settled = true; clearTimeout(timer); resolveDone({ code: code ?? -1, timedOut, error: error?.message ?? null, output: Buffer.concat(chunks).toString('utf8') }); };
    child.once('error', error => finish(-1, error)); child.once('close', code => finish(code));
  });
}

export async function executeReadyTasks({ repoRoot, mainRoot, stateRoot, runId, plan }) {
  validateExecutionPlan(plan);
  const paths = pathsFor(stateRoot, runId); mkdirSync(paths.gates, { recursive: true }); mkdirSync(paths.diagnostics, { recursive: true });
  let state;
  if (existsSync(paths.state)) {
    state = readJson(paths.state, 'orchestrator state');
    if (state.schema !== STATE_SCHEMA || state.runId !== runId || state.planDigest !== sha256(JSON.stringify(plan))) return { exitCode: EXIT.corrupted, error: 'state does not match the current plan' };
    validateEventStream(paths, state);
  } else {
    const facts = repositoryFacts(repoRoot);
    state = initialState(runId, plan, { ...facts, mainRoot }, repoRoot);
    appendEvent(paths, state, 'run-created', { baseCommit: state.baseCommit, branch: state.automationBranch }); atomicJson(paths.state, state);
  }
  for (const [id, record] of Object.entries(state.tasks)) if (record.status === 'running') { record.status = 'pending'; appendEvent(paths, state, 'task-recovered', { taskId: id }); }
  let blocked = false;
  for (const task of plan.tasks) {
    const record = state.tasks[task.id];
    if (record.status === 'passed') continue;
    if (task.dependsOn.some(id => state.tasks[id]?.status !== 'passed')) continue;
    const missingGates = task.humanGateIds.filter(id => !readGate(paths, id));
    if (missingGates.length) { record.status = 'blocked'; record.blockedBy = missingGates; blocked = true; appendEvent(paths, state, 'task-blocked', { taskId: task.id, humanGateIds: missingGates }); atomicJson(paths.state, state); continue; }
    const overlap = checkMainOverlap(mainRoot, task);
    if (overlap.length) { record.status = 'blocked'; record.blockedBy = ['main-worktree-overlap']; record.overlap = overlap.slice(0, 50); blocked = true; appendEvent(paths, state, 'task-blocked', { taskId: task.id, reason: 'main-worktree-overlap', count: overlap.length }); atomicJson(paths.state, state); continue; }
    const digest = taskInputDigest(repoRoot, task, plan.version);
    const changesBefore = worktreeChanges(repoRoot);
    if (changesBefore.length) {
      record.status = 'blocked'; record.blockedBy = ['isolated-worktree-not-clean']; record.overlap = changesBefore.slice(0, 50); blocked = true;
      appendEvent(paths, state, 'task-blocked', { taskId: task.id, reason: 'isolated-worktree-not-clean', count: changesBefore.length }); atomicJson(paths.state, state); continue;
    }
    record.status = 'running'; record.attempts += 1; record.inputDigest = digest.digest; delete record.blockedBy; delete record.overlap;
    appendEvent(paths, state, 'task-started', { taskId: task.id, inputDigest: digest.digest, files: digest.files, bytes: digest.bytes }); atomicJson(paths.state, state);
    try {
      for (const command of task.commands) {
        const result = await runCommand(repoRoot, command);
        const diagnostic = { taskId: task.id, argv: command.argv, exitCode: result.code, timedOut: result.timedOut, outputSha256: sha256(result.output), outputTail: result.output.slice(-4000) };
        atomicJson(join(paths.diagnostics, `${task.id}-attempt-${record.attempts}.json`), diagnostic);
        if (!command.expectedExitCodes.includes(result.code) || result.timedOut || result.error) throw new Error(`command failed (${result.code}): ${command.argv.join(' ')}`);
      }
      const unexpectedWrites = worktreeChanges(repoRoot).filter(path => !allowedWrite(path, task.writeAllowlist));
      if (unexpectedWrites.length) throw new Error(`command changed paths outside the write allowlist: ${unexpectedWrites.join(', ')}`);
      const artifactBytes = checkExpectedArtifacts(repoRoot, task);
      record.status = 'passed'; record.passedAt = now(); record.evidence = [{ type: 'task-run', inputDigest: digest.digest, artifactBytes, requirementIds: task.requirementIds }];
      appendEvent(paths, state, 'task-passed', { taskId: task.id, inputDigest: digest.digest, requirementIds: task.requirementIds }); atomicJson(paths.state, state);
    } catch (error) {
      record.status = 'failed'; record.error = error.message; appendEvent(paths, state, 'task-failed', { taskId: task.id, error: error.message }); atomicJson(paths.state, state);
      return { exitCode: EXIT.taskFailed, state, error: error.message };
    }
  }
  const remaining = Object.values(state.tasks).filter(item => item.status !== 'passed');
  return { exitCode: remaining.length ? (blocked ? EXIT.humanGate : EXIT.taskFailed) : EXIT.passed, state };
}

export function summarizeState(state) {
  const counts = {};
  for (const task of Object.values(state.tasks)) counts[task.status] = (counts[task.status] ?? 0) + 1;
  return { runId: state.runId, baseCommit: state.baseCommit, automationBranch: state.automationBranch, updatedAt: state.updatedAt, counts, tasks: Object.entries(state.tasks).map(([id, value]) => ({ id, status: value.status, attempts: value.attempts, blockedBy: value.blockedBy ?? [] })) };
}

function parseArgs(argv) {
  const [command = 'status', ...rest] = argv; const options = {};
  for (let index = 0; index < rest.length; index += 1) if (rest[index].startsWith('--')) options[rest[index].slice(2)] = rest[index + 1]?.startsWith('--') || rest[index + 1] === undefined ? true : rest[++index];
  return { command, options };
}

async function main() {
  const { command, options } = parseArgs(process.argv.slice(2));
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const facts = repositoryFacts(repoRoot); const mainRoot = facts.mainRoot;
  const stateRoot = join(mainRoot, '.work', 'constraint-integration');
  const planPath = join(repoRoot, 'constraint-hub', 'integration', 'execution-plan.json');
  let plan;
  try { plan = validateExecutionPlan(readJson(planPath, 'execution plan')); } catch (error) { console.error(error.message); return error.code === 'STATE_CORRUPTED' ? EXIT.corrupted : EXIT.incompatible; }
  if (command === 'plan') { console.log(JSON.stringify({ schema: plan.schema, version: plan.version, tasks: plan.tasks.map(task => ({ id: task.id, phase: task.phase, dependsOn: task.dependsOn, humanGateIds: task.humanGateIds })) }, null, 2)); return EXIT.passed; }
  if (command === 'probe') { console.error('probe tasks are not implemented by the bootstrap increment'); return EXIT.incompatible; }
  const runId = typeof options['run-id'] === 'string' ? options['run-id'] : latestRun(stateRoot) ?? `run-${Date.now()}`;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,80}$/.test(runId)) { console.error('invalid run id'); return EXIT.incompatible; }
  const paths = pathsFor(stateRoot, runId);
  if (command === 'status') {
    if (!existsSync(paths.state)) { console.error(`run state not found: ${runId}`); return EXIT.incompatible; }
    try { console.log(JSON.stringify(summarizeState(readJson(paths.state, 'orchestrator state')), null, 2)); return EXIT.passed; } catch (error) { console.error(error.message); return EXIT.corrupted; }
  }
  if (command === 'run' || command === 'resume') {
    const result = await executeReadyTasks({ repoRoot, mainRoot, stateRoot, runId, plan });
    if (result.state) console.log(JSON.stringify(summarizeState(result.state), null, 2));
    if (result.error) console.error(result.error);
    return result.exitCode;
  }
  if (command === 'verify' && options.final) {
    if (!existsSync(paths.state)) { console.error(`run state not found: ${runId}`); return EXIT.incompatible; }
    try {
      const state = readJson(paths.state, 'orchestrator state'); const summary = summarizeState(state); const complete = Object.values(state.tasks).every(task => task.status === 'passed');
      mkdirSync(paths.final, { recursive: true }); atomicJson(join(paths.final, 'final-acceptance.json'), { schema: 'embedkit.constraint-integration-final-acceptance', version: 1, generatedAt: now(), sourceCommit: facts.head, complete, summary, privacy: 'No credentials, absolute project paths, configuration contents, or user source are included.' });
      console.log(JSON.stringify({ complete, summary }, null, 2)); return complete ? EXIT.passed : (Object.values(state.tasks).some(task => task.status === 'blocked') ? EXIT.humanGate : EXIT.taskFailed);
    } catch (error) { console.error(error.message); return error.code === 'STATE_CORRUPTED' ? EXIT.corrupted : EXIT.internal; }
  }
  console.error(`unsupported command: ${command}`); return EXIT.incompatible;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main().then(code => { process.exitCode = code; }).catch(error => { console.error(error.stack ?? error.message); process.exitCode = EXIT.internal; });

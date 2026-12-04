import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { executeReadyTasks, summarizeState, taskInputDigest, validateExecutionPlan, validateRelativePath, EXIT } from './constraint-integration-orchestrator.mjs';

const temporary = name => {
  const root = join(tmpdir(), `embedkit-orchestrator-${name}-${process.pid}-${Date.now()}`);
  mkdirSync(root, { recursive: true });
  return root;
};

const task = (patch = {}) => ({ id: 'phase-0-test-task', phase: 0, requirementIds: ['CH-AUTO-01'], dependsOn: [], platforms: [process.platform], executionMode: 'write-serial', inputGlobs: ['input.txt'], writeAllowlist: ['output.txt'], commands: [{ argv: ['node', '-e', 'process.exit(0)'], workingDirectory: '.', timeoutMs: 5000, networkPolicy: 'deny', envAllowlist: ['PATH', 'SYSTEMROOT', 'WINDIR'], expectedExitCodes: [0] }], expectedArtifacts: ['input.txt'], artifactBytesLimit: 1024, tests: ['self test'], humanGateIds: [], checkpointGroup: 'phase-0-test', ...patch });
const plan = (...tasks) => ({ schema: 'embedkit.constraint-integration-execution-plan', version: 1, tasks });

test('validates the reviewed graph and rejects traversal, forbidden roots, cycles and duplicate ids', () => {
  assert.equal(validateExecutionPlan(plan(task())).tasks.length, 1);
  for (const value of ['../secret', 'C:\\secret', '/secret', '.git/config', '.work/run', 'src/*.js']) assert.throws(() => validateRelativePath(value, { allowTree: true }), /unsafe|unsupported/);
  assert.throws(() => validateExecutionPlan(plan(task(), task())), /duplicates/);
  assert.throws(() => validateExecutionPlan(plan(task({ id: 'task-one', dependsOn: ['task-two'] }), task({ id: 'task-two', dependsOn: ['task-one'] }))), /cycle/);
});

test('hashes bounded declared inputs and changes the digest with content', () => {
  const root = temporary('digest');
  try {
    writeFileSync(join(root, 'input.txt'), 'one'); const first = taskInputDigest(root, task());
    writeFileSync(join(root, 'input.txt'), 'two'); const second = taskInputDigest(root, task());
    assert.equal(first.files, 1); assert.notEqual(first.digest, second.digest);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runs a fixed shell-free task, records hash-chained state and reuses a passed result', async () => {
  const repoRoot = temporary('run'), mainRoot = temporary('main'), stateRoot = join(mainRoot, '.work', 'constraint-integration');
  try {
    writeFileSync(join(repoRoot, 'input.txt'), 'evidence');
    const git = (await import('node:child_process')).execFileSync;
    git('git', ['init'], { cwd: repoRoot }); git('git', ['config', 'user.email', 'test@embedkit.local'], { cwd: repoRoot }); git('git', ['config', 'user.name', 'EmbedKit Test'], { cwd: repoRoot }); git('git', ['add', 'input.txt'], { cwd: repoRoot }); git('git', ['commit', '-m', 'fixture'], { cwd: repoRoot });
    git('git', ['init'], { cwd: mainRoot });
    const first = await executeReadyTasks({ repoRoot, mainRoot, stateRoot, runId: 'run-test', plan: plan(task()) });
    assert.equal(first.exitCode, EXIT.passed); assert.deepEqual(summarizeState(first.state).counts, { passed: 1 });
    const second = await executeReadyTasks({ repoRoot, mainRoot, stateRoot, runId: 'run-test', plan: plan(task()) });
    assert.equal(second.exitCode, EXIT.passed); assert.equal(second.state.tasks['phase-0-test-task'].attempts, 1);
    const events = readFileSync(join(stateRoot, 'run-test', 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(events[1].previousHash, events[0].hash); assert.equal(events.at(-1).type, 'task-passed');
  } finally { rmSync(repoRoot, { recursive: true, force: true }); rmSync(mainRoot, { recursive: true, force: true }); }
});

test('blocks on an unapproved human gate without running the command', async () => {
  const repoRoot = temporary('gate-repo'), mainRoot = temporary('gate-main'), stateRoot = join(mainRoot, '.work', 'constraint-integration');
  try {
    writeFileSync(join(repoRoot, 'input.txt'), 'evidence');
    const git = (await import('node:child_process')).execFileSync;
    git('git', ['init'], { cwd: repoRoot }); git('git', ['config', 'user.email', 'test@embedkit.local'], { cwd: repoRoot }); git('git', ['config', 'user.name', 'EmbedKit Test'], { cwd: repoRoot }); git('git', ['add', 'input.txt'], { cwd: repoRoot }); git('git', ['commit', '-m', 'fixture'], { cwd: repoRoot }); git('git', ['init'], { cwd: mainRoot });
    const result = await executeReadyTasks({ repoRoot, mainRoot, stateRoot, runId: 'run-gate', plan: plan(task({ humanGateIds: ['HG-02'] })) });
    assert.equal(result.exitCode, EXIT.humanGate); assert.equal(result.state.tasks['phase-0-test-task'].status, 'blocked'); assert.equal(result.state.tasks['phase-0-test-task'].attempts, 0);
  } finally { rmSync(repoRoot, { recursive: true, force: true }); rmSync(mainRoot, { recursive: true, force: true }); }
});

test('fails closed for main-worktree overlap and damaged state', async () => {
  const repoRoot = temporary('overlap-repo'), mainRoot = temporary('overlap-main'), stateRoot = join(mainRoot, '.work', 'constraint-integration');
  try {
    writeFileSync(join(repoRoot, 'input.txt'), 'clean'); writeFileSync(join(mainRoot, 'input.txt'), 'base');
    const git = (await import('node:child_process')).execFileSync;
    for (const root of [repoRoot, mainRoot]) { git('git', ['init'], { cwd: root }); git('git', ['config', 'user.email', 'test@embedkit.local'], { cwd: root }); git('git', ['config', 'user.name', 'EmbedKit Test'], { cwd: root }); git('git', ['add', 'input.txt'], { cwd: root }); git('git', ['commit', '-m', 'fixture'], { cwd: root }); }
    writeFileSync(join(mainRoot, 'input.txt'), 'user change');
    const result = await executeReadyTasks({ repoRoot, mainRoot, stateRoot, runId: 'run-overlap', plan: plan(task()) });
    assert.equal(result.exitCode, EXIT.humanGate); assert.deepEqual(result.state.tasks['phase-0-test-task'].blockedBy, ['main-worktree-overlap']);
    writeFileSync(join(stateRoot, 'run-overlap', 'state.json'), '{broken');
    await assert.rejects(() => executeReadyTasks({ repoRoot, mainRoot, stateRoot, runId: 'run-overlap', plan: plan(task()) }), /damaged/);
  } finally { rmSync(repoRoot, { recursive: true, force: true }); rmSync(mainRoot, { recursive: true, force: true }); }
});

test('detects a damaged event hash chain and ignores a half-written trailing event', async () => {
  const repoRoot = temporary('events-repo'), mainRoot = temporary('events-main'), stateRoot = join(mainRoot, '.work', 'constraint-integration');
  try {
    writeFileSync(join(repoRoot, 'input.txt'), 'clean');
    const git = (await import('node:child_process')).execFileSync;
    git('git', ['init'], { cwd: repoRoot }); git('git', ['config', 'user.email', 'test@embedkit.local'], { cwd: repoRoot }); git('git', ['config', 'user.name', 'EmbedKit Test'], { cwd: repoRoot }); git('git', ['add', 'input.txt'], { cwd: repoRoot }); git('git', ['commit', '-m', 'fixture'], { cwd: repoRoot }); git('git', ['init'], { cwd: mainRoot });
    const first = await executeReadyTasks({ repoRoot, mainRoot, stateRoot, runId: 'run-events', plan: plan(task()) });
    assert.equal(first.exitCode, EXIT.passed);
    const eventPath = join(stateRoot, 'run-events', 'events.jsonl');
    writeFileSync(eventPath, `${readFileSync(eventPath, 'utf8')}{partial`);
    const recovered = await executeReadyTasks({ repoRoot, mainRoot, stateRoot, runId: 'run-events', plan: plan(task()) });
    assert.equal(recovered.exitCode, EXIT.passed);
    const events = readFileSync(eventPath, 'utf8').trim().split('\n').map(JSON.parse);
    events[0].detail.branch = 'tampered'; writeFileSync(eventPath, `${events.map(JSON.stringify).join('\n')}\n`);
    await assert.rejects(() => executeReadyTasks({ repoRoot, mainRoot, stateRoot, runId: 'run-events', plan: plan(task()) }), /hash chain/);
  } finally { rmSync(repoRoot, { recursive: true, force: true }); rmSync(mainRoot, { recursive: true, force: true }); }
});

test('recovers a committed running task to a new bounded attempt', async () => {
  const repoRoot = temporary('resume-repo'), mainRoot = temporary('resume-main'), stateRoot = join(mainRoot, '.work', 'constraint-integration');
  try {
    writeFileSync(join(repoRoot, 'input.txt'), 'clean');
    const git = (await import('node:child_process')).execFileSync;
    git('git', ['init'], { cwd: repoRoot }); git('git', ['config', 'user.email', 'test@embedkit.local'], { cwd: repoRoot }); git('git', ['config', 'user.name', 'EmbedKit Test'], { cwd: repoRoot }); git('git', ['add', 'input.txt'], { cwd: repoRoot }); git('git', ['commit', '-m', 'fixture'], { cwd: repoRoot }); git('git', ['init'], { cwd: mainRoot });
    const first = await executeReadyTasks({ repoRoot, mainRoot, stateRoot, runId: 'run-resume', plan: plan(task()) });
    assert.equal(first.exitCode, EXIT.passed);
    const statePath = join(stateRoot, 'run-resume', 'state.json'), interrupted = JSON.parse(readFileSync(statePath, 'utf8'));
    interrupted.tasks['phase-0-test-task'].status = 'running'; interrupted.tasks['phase-0-test-task'].attempts = 1;
    writeFileSync(statePath, `${JSON.stringify(interrupted, null, 2)}\n`);
    const resumed = await executeReadyTasks({ repoRoot, mainRoot, stateRoot, runId: 'run-resume', plan: plan(task()) });
    assert.equal(resumed.exitCode, EXIT.passed); assert.equal(resumed.state.tasks['phase-0-test-task'].attempts, 2);
    assert.match(readFileSync(join(stateRoot, 'run-resume', 'events.jsonl'), 'utf8'), /task-recovered/);
  } finally { rmSync(repoRoot, { recursive: true, force: true }); rmSync(mainRoot, { recursive: true, force: true }); }
});

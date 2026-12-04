import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runAgentCli } from './agent-cli.mjs';

const sink = () => { let value = ''; return { stream: { write: chunk => { value += chunk; } }, value: () => value }; };

test('exports bounded path-free Constraint Hub diagnostics without requiring Pages', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-agent-cli-'));
  try {
    const output = sink(), error = sink();
    assert.equal(await runAgentCli(['diagnostics', 'export'], { stdout: output.stream, stderr: error.stream, dataRoot: root }), 0);
    const report = JSON.parse(output.value());
    assert.equal(report.schema, 'embedkit.agent-diagnostics'); assert.equal(report.constraintHub.state, 'ready');
    assert.equal(output.value().includes(root), false); assert.equal(error.value(), '');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('returns a distinct recovery exit code for damaged local state', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-agent-cli-damaged-'));
  try {
    await mkdir(join(root, 'constraint-hub'), { recursive: true }); await writeFile(join(root, 'constraint-hub', 'registry.json'), '{broken');
    const output = sink(), error = sink();
    assert.equal(await runAgentCli(['constraints', 'status', '--json'], { stdout: output.stream, stderr: error.stream, dataRoot: root }), 3);
    const report = JSON.parse(output.value()); assert.equal(report.constraintHub.state, 'read-only-recovery'); assert.equal(output.value().includes(root), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

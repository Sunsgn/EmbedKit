import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { inspectClient } from './local-compatibility-probe.mjs';

test('records bounded client/version evidence without executable or absolute paths', () => {
  const root = join(tmpdir(), `embedkit-client-probe-${process.pid}-${Date.now()}`);
  try {
    mkdirSync(join(root, '.codex'), { recursive: true });
    writeFileSync(join(root, '.codex', 'config.toml'), '[mcp_servers.embedkit_constraints]\ncommand="node"\nargs=["constraint-hub/mcp/project-server.mjs"]\n');
    const result = inspectClient({ id: 'codex', executable: 'codex', versionArgs: ['--version'], configPath: '.codex/config.toml', expected: ['[mcp_servers.embedkit_constraints]', 'constraint-hub/mcp/project-server.mjs'] }, { root, run: () => ({ status: 0, stdout: 'codex-cli 0.172.0\n', stderr: '' }) });
    assert.deepEqual(result, { id: 'codex', detected: true, version: 'codex-cli 0.172.0', transport: 'stdio', projectConfig: { relativePath: '.codex/config.toml', present: true, matchesCandidateLauncher: true, sha256: result.projectConfig.sha256 }, discoveryStatus: 'configured-not-approved', realCallStatus: 'not-run-human-gate' });
    assert.doesNotMatch(JSON.stringify(result), /[A-Za-z]:[\\/]/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('degrades an unavailable client and mismatched project configuration explicitly', () => {
  const unavailable = inspectClient({ id: 'gemini-cli', executable: 'gemini', versionArgs: ['--version'], configPath: '.gemini/settings.json', expected: ['embedkit_constraints'] }, { root: tmpdir(), run: () => ({ status: null, error: new Error('missing'), stdout: '', stderr: '' }) });
  assert.equal(unavailable.detected, false); assert.equal(unavailable.version, null); assert.equal(unavailable.discoveryStatus, 'client-unavailable'); assert.equal(unavailable.projectConfig.present, false);
});

import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveAgentDataRoot } from '../server/agent-data-root.js';
import { createConstraintPackageStore } from '../server/constraint-package-store.js';

export async function runAgentCli(args, { stdout = process.stdout, stderr = process.stderr, dataRoot = resolveAgentDataRoot() } = {}) {
  const json = args.includes('--json');
  const command = args.filter(value => value !== '--json').join(' ');
  if (command !== 'constraints status' && command !== 'diagnostics export') {
    stderr.write('Usage: agent-cli constraints status --json | diagnostics export\n');
    return 2;
  }
  const store = createConstraintPackageStore({ rootDir: join(dataRoot, 'constraint-hub'), getSelection: () => { throw new Error('Selections are unavailable in diagnostic mode'); } });
  const status = await store.status();
  const output = command === 'constraints status' ? { schemaVersion: 1, agentData: 'per-user', constraintHub: status } : {
    schema: 'embedkit.agent-diagnostics',
    version: 1,
    privacy: 'No absolute paths, credentials, project contents, or configuration contents are included.',
    constraintHub: status,
  };
  stdout.write(`${json || command === 'diagnostics export' ? JSON.stringify(output, null, 2) : `Constraint Hub: ${status.state} (${status.releaseCount} releases)`}\n`);
  return status.state === 'read-only-recovery' ? 3 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await runAgentCli(process.argv.slice(2));

import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const proxyRoot = resolve(import.meta.dirname, '..');
const projectRoot = resolve(proxyRoot, '..');
const frontendRoot = join(projectRoot, 'frontend');
const options = Object.fromEntries(process.argv.slice(2).map(value => value.split('=', 2)));
const platform = options['--platform'] || process.platform;
const arch = options['--arch'] || process.arch;
const output = resolve(proxyRoot, options['--output'] || join('dist', `embedkit-local-test-${platform}-${arch}`));
const outputRelative = relative(proxyRoot, output);
if (outputRelative.startsWith('..') || outputRelative === '') throw new Error('Output must stay inside the proxy directory.');
if (platform !== process.platform || arch !== process.arch) throw new Error(`A portable runtime must be built on the matching ${platform}/${arch} host.`);

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}.`);
}

const npmCli = process.env.npm_execpath;
if (npmCli) run(process.execPath, [npmCli, 'run', 'build'], frontendRoot);
else run('npm', ['run', 'build'], frontendRoot);
run(process.execPath, [join(proxyRoot, 'scripts', 'build-portable-package.mjs'), `--platform=${platform}`, `--arch=${arch}`, `--output=${output}`], proxyRoot);

const frontendDist = join(frontendRoot, 'dist');
if (!existsSync(join(frontendDist, 'index.html'))) throw new Error('Frontend production build did not create dist/index.html.');
cpSync(frontendDist, join(output, 'frontend'), { recursive: true });
mkdirSync(join(output, 'launcher'), { recursive: true });
for (const file of ['local-static-server.mjs', 'local-test.mjs']) copyFileSync(join(proxyRoot, 'launcher', file), join(output, 'launcher', file));

if (platform === 'win32') {
  const launcherName = 'start-embedkit.cmd';
  writeFileSync(join(output, launcherName), [
    '@echo off',
    'setlocal',
    'cd /d "%~dp0"',
    'title EmbedKit Local Test',
    'echo Starting EmbedKit local test system...',
    '"%~dp0runtime\\node.exe" "%~dp0launcher\\local-test.mjs"',
    'set "EMBEDKIT_EXIT_CODE=%ERRORLEVEL%"',
    'if not "%EMBEDKIT_EXIT_CODE%"=="0" (',
    '  echo.',
    '  echo EmbedKit failed to start. Review the message above.',
    '  pause',
    ')',
    'endlocal & exit /b %EMBEDKIT_EXIT_CODE%',
    '',
  ].join('\r\n'));
  writeFileSync(join(output, 'start-agent.cmd'), [
    '@echo off',
    'echo This compatibility entry now starts the complete EmbedKit local test system.',
    `call "%~dp0${launcherName}"`,
    '',
  ].join('\r\n'));
}

const agentPackage = JSON.parse(readFileSync(join(proxyRoot, 'package.json'), 'utf8'));
writeFileSync(join(output, 'local-test-manifest.json'), `${JSON.stringify({
  schema: 'embedkit.local-test-package',
  version: 1,
  agentVersion: agentPackage.version,
  platform,
  arch,
  nodeVersion: process.version,
  frontendBasePath: '/EmbedKit/',
  frontendUrl: 'http://127.0.0.1:3000/EmbedKit/',
  agentUrl: 'http://127.0.0.1:9999',
  entry: platform === 'win32' ? 'start-embedkit.cmd' : 'launcher/local-test.mjs',
}, null, 2)}\n`);
writeFileSync(join(output, 'START-LOCAL-TEST.txt'), [
  'EmbedKit local test package',
  '',
  '1. Extract the complete package before running it.',
  '2. Double-click start-embedkit.cmd.',
  '3. Keep the command window open while using EmbedKit.',
  '4. Press Ctrl+C or close the command window to stop both the web UI and Local Agent.',
  '',
  'The browser opens http://127.0.0.1:3000/EmbedKit/ automatically.',
  'The Local Agent listens only on http://127.0.0.1:9999.',
  'If either port is occupied, close the older EmbedKit instance and start again.',
  'Source code, firmware, logs, and device data remain on this computer.',
  '',
].join('\r\n'));

console.log(`Complete local test package staged at ${output}.`);

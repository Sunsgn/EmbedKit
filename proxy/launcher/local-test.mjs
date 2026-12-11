import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStaticHandler } from './local-static-server.mjs';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packagedAgentEntry = join(packageRoot, 'proxy', 'proxy.js');
const { startServer: startAgent } = await import(existsSync(packagedAgentEntry) ? '../proxy/proxy.js' : '../proxy.js');
const frontendRoot = join(packageRoot, 'frontend');
const frontendHost = '127.0.0.1';
const frontendPort = Number.parseInt(process.env.EMBEDKIT_FRONTEND_PORT || '3000', 10);
const frontendUrl = `http://${frontendHost}:${frontendPort}/EmbedKit/`;

function fail(message, error) {
  console.error(`\n[EmbedKit] ${message}`);
  if (error?.code === 'EADDRINUSE') console.error('The required port is already in use. Close the existing EmbedKit process and try again.');
  else if (error) console.error(error.message || error);
  process.exitCode = 1;
}

function openBrowser(url) {
  if (process.env.EMBEDKIT_NO_BROWSER === '1') return;
  try {
    let child;
    if (process.platform === 'win32') child = spawn('cmd.exe', ['/d', '/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
    else if (process.platform === 'darwin') child = spawn('open', [url], { detached: true, stdio: 'ignore' });
    else child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    child.unref();
  } catch (error) {
    console.warn(`[EmbedKit] Could not open the browser automatically: ${error.message}`);
    console.warn(`[EmbedKit] Open this address manually: ${url}`);
  }
}

export async function detectCompatibleAgent({ url = 'http://127.0.0.1:9999/api/agent/status', timeoutMs = 2000 } = {}) {
  try {
    const response = await fetch(url, {
      headers: { 'X-EmbedKit-Protocol': '1' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const status = await response.json();
    if (status?.available !== true || status?.protocolVersion !== 1) return null;
    return status;
  } catch {
    return null;
  }
}

function waitUntilListening(server) {
  if (server.listening) return Promise.resolve();
  return new Promise((resolveListening, rejectListening) => {
    const cleanup = () => {
      server.off('listening', onListening);
      server.off('error', onError);
    };
    const onListening = () => { cleanup(); resolveListening(); };
    const onError = error => { cleanup(); rejectListening(error); };
    server.once('listening', onListening);
    server.once('error', onError);
  });
}

async function closeServer(server) {
  if (!server?.listening) return;
  await new Promise(resolveClose => server.close(() => resolveClose()));
}

async function main() {
  if (!Number.isInteger(frontendPort) || frontendPort < 1 || frontendPort > 65535) throw new Error('EMBEDKIT_FRONTEND_PORT must be an integer from 1 to 65535.');
  if (!existsSync(join(frontendRoot, 'index.html'))) throw new Error('Packaged frontend is missing. Extract the complete package before starting EmbedKit.');

  const webServer = createServer(createStaticHandler({ rootDirectory: frontendRoot }));
  const existingAgent = await detectCompatibleAgent();
  const agentServer = existingAgent ? null : startAgent();
  const webReady = waitUntilListening(webServer);
  const agentReady = agentServer ? waitUntilListening(agentServer) : Promise.resolve();
  webServer.listen(frontendPort, frontendHost);

  try {
    await Promise.all([webReady, agentReady]);
  } catch (error) {
    await Promise.allSettled([closeServer(webServer), closeServer(agentServer)]);
    throw error;
  }

  console.log(`\n[EmbedKit] Local test system is ready: ${frontendUrl}`);
  if (existingAgent) console.log(`[EmbedKit] Reusing compatible Local Agent ${existingAgent.version || 'unknown'} already running on port 9999.`);
  console.log('[EmbedKit] Keep this window open. Press Ctrl+C or close it to stop.');
  webServer.on('error', error => console.error(`[EmbedKit] Web server error: ${error.message}`));
  agentServer?.on('error', error => console.error(`[EmbedKit] Local Agent error: ${error.message}`));
  openBrowser(frontendUrl);

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    console.log('\n[EmbedKit] Stopping...');
    await Promise.allSettled([closeServer(webServer), closeServer(agentServer)]);
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (!process.env.NODE_TEST_CONTEXT) main().catch(error => fail('Local test system could not start.', error));

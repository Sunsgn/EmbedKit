import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const launcher = resolve(dirname(fileURLToPath(import.meta.url)), '../../constraint-hub/mcp/project-server.mjs');
const MAX_CAPTURE_BYTES = 64 * 1024;

export async function probeConstraintHubCandidate({ spawnProcess = spawn, timeoutMs = 20_000 } = {}) {
  return await new Promise(resolveDone => {
    const child = spawnProcess(process.execPath, [launcher], {
      cwd: resolve(dirname(fileURLToPath(import.meta.url)), '../..'),
      env: { PATH: process.env.PATH ?? '', SYSTEMROOT: process.env.SYSTEMROOT ?? '', WINDIR: process.env.WINDIR ?? '', TEMP: process.env.TEMP ?? '', TMP: process.env.TMP ?? '' },
      shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const iterator = lines[Symbol.asyncIterator](); let settled = false, captured = 0;
    const finish = value => { if (settled) return; settled = true; clearTimeout(timer); lines.close(); if (child.exitCode === null) child.kill(); resolveDone(value); };
    child.stderr.on('data', chunk => { captured += chunk.length; if (captured > MAX_CAPTURE_BYTES) finish({ ok: false, code: 'output-limit' }); });
    child.once('error', () => finish({ ok: false, code: 'launcher-unavailable' }));
    const timer = setTimeout(() => finish({ ok: false, code: 'timeout' }), timeoutMs);
    (async () => {
      try {
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'embedkit-local-agent', version: '1' } } })}\n`);
        const initialized = JSON.parse((await iterator.next()).value);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'constraints_package_status', arguments: {} } })}\n`);
        const response = JSON.parse((await iterator.next()).value), status = response.result?.structuredContent, boundary = response.result?._meta?.constraintHubBoundary;
        if (initialized.result?.serverInfo?.name !== 'embedkit-constraint-hub' || status?.ruleCount !== 25 || boundary?.readOnly !== true || boundary?.formalRelease !== false) return finish({ ok: false, code: 'boundary-mismatch' });
        finish({ ok: true, packageVersion: status.packageVersion, packageSha256: status.packageSha256, ruleCount: status.ruleCount, mode: boundary.mode, readOnly: true, formalRelease: false });
      } catch { finish({ ok: false, code: 'invalid-response' }); }
    })();
  });
}

export function createConstraintHubService({ candidateEnabled = false, probe = probeConstraintHubCandidate, packageStore = null, authorizeImport = null, clock = () => new Date().toISOString() } = {}) {
  let lastCheck = null, activeProbe = null;
  const publicStatus = () => ({
    schemaVersion: 1,
    available: true,
    enabled: candidateEnabled,
    mode: candidateEnabled ? 'candidate-preview' : 'disabled',
    readOnly: true,
    formalRelease: false,
    projectWrites: false,
    health: lastCheck?.ok ? 'passed' : lastCheck ? 'failed' : 'not-run',
    lastCheckedAt: lastCheck?.checkedAt ?? null,
    package: lastCheck?.ok ? { version: lastCheck.packageVersion ?? null, sha256: lastCheck.packageSha256 ?? null, ruleCount: lastCheck.ruleCount, mode: lastCheck.mode } : null,
    error: lastCheck && !lastCheck.ok ? { code: lastCheck.code } : null,
    limits: { selfTestTimeoutMs: 20_000, maxCapturedBytes: MAX_CAPTURE_BYTES },
    boundary: candidateEnabled
      ? 'Candidate preview was explicitly enabled for local diagnostics. It is not a formal release and cannot modify projects.'
      : 'Candidate preview is disabled by default. Enablement requires an explicit local Agent environment setting.'
  });
  return Object.freeze({
    status: publicStatus,
    packageStatus: async () => packageStore ? packageStore.status() : ({ schemaVersion: 1, state: 'unavailable', releaseCount: 0, activeRuntimeBundleSha256: null, releases: [] }),
    importRelease: async options => {
      if (!packageStore) throw Object.assign(new Error('Package store unavailable'), { code: 'package-store-unavailable' });
      if (typeof authorizeImport !== 'function') throw Object.assign(new Error('Local approval is unavailable; formal package import remains disabled'), { code: 'local-approval-unavailable' });
      if (!await authorizeImport(options)) throw Object.assign(new Error('Formal package import requires a valid one-time local approval'), { code: 'local-approval-required' });
      return packageStore.importRelease(options);
    },
    async selfTest() {
      if (!candidateEnabled) return { ok: false, status: 409, error: { code: 'candidate-preview-disabled', message: 'Candidate preview is disabled by default.' }, constraintHub: publicStatus() };
      if (!activeProbe) activeProbe = Promise.resolve().then(() => probe()).catch(() => ({ ok: false, code: 'internal-error' })).finally(() => { activeProbe = null; });
      const result = await activeProbe; lastCheck = { ...result, checkedAt: clock() };
      return result.ok ? { ok: true, status: 200, constraintHub: publicStatus() } : { ok: false, status: 503, error: { code: result.code || 'self-test-failed', message: 'Constraint Hub self-test failed safely.' }, constraintHub: publicStatus() };
    }
  });
}

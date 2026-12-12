import assert from 'node:assert/strict';
import test from 'node:test';
import net from 'node:net';
import dgram from 'node:dgram';
import { EventEmitter, once } from 'node:events';
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { authorizeBuildArtifact, classifySerialDriverDevice, configureFilePickerAdapter, configureInstallManifestRegistry, configurePartDocumentBinaryFetcher, configurePartDocumentFetcher, configureSerialAdapter, configureSerialDriverAdapter, configureSoftwareInstallerAdapter, createBuildCommand, decodeNetworkPayload, extractOfficialDocuments, extractSoftwareVersion, extractUsbHardwareIdentity, hashBuildArtifact, isAllowedOrigin, parseBuildDiagnostic, parsePnpUtilProblemDevices, receiveSerialData, startServer, validateArchiveEntries, validateHostAndPort, validateInstallManifest, validateOfficialPartDocumentUrl, validateProxyTarget, validateSerialOptions } from './proxy.js';

class VirtualSerialPort extends EventEmitter {
  constructor(options) { super(); this.options = options; this.isOpen = false; this.signals = { dtr: false, rts: false }; }
  open(callback) { this.isOpen = true; queueMicrotask(() => callback()); }
  close(callback) { this.isOpen = false; queueMicrotask(() => { this.emit('close'); callback?.(); }); }
  write(payload, callback) { const copy = Buffer.from(payload); queueMicrotask(() => { this.emit('data', copy); callback(); }); }
  drain(callback) { queueMicrotask(() => callback()); }
  set(signals, callback) { this.signals = { ...this.signals, ...signals }; queueMicrotask(() => callback()); }
  update(options, callback) { this.options = { ...this.options, ...options }; queueMicrotask(() => callback()); }
}

const virtualSerialAdapter = {
  list: async () => [{ path: 'VIRTUAL0', manufacturer: 'EmbedKit', serialNumber: 'EK-LOOP-1', friendlyName: 'EmbedKit Virtual Loopback' }],
  create: options => new VirtualSerialPort(options),
};

function elfWithMainSymbol() {
  const bytes = Buffer.alloc(0x380), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), sectionNames = Buffer.from('\0.shstrtab\0.text\0.symtab\0.strtab\0'), symbolNames = Buffer.from('\0main\0');
  bytes.set([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1]);
  view.setUint16(16, 2, true); view.setUint16(18, 40, true); view.setUint32(20, 1, true); view.setUint32(24, 0x08000101, true);
  view.setUint32(32, 0x200, true); view.setUint16(40, 52, true); view.setUint16(46, 40, true); view.setUint16(48, 5, true); view.setUint16(50, 1, true);
  bytes.set(sectionNames, 0x80); bytes.set(symbolNames, 0xc0);
  const section = (index, name, type, flags, address, offset, size, entrySize = 0, link = 0) => { const base = 0x200 + index * 40; view.setUint32(base, name, true); view.setUint32(base + 4, type, true); view.setUint32(base + 8, flags, true); view.setUint32(base + 12, address, true); view.setUint32(base + 16, offset, true); view.setUint32(base + 20, size, true); view.setUint32(base + 24, link, true); view.setUint32(base + 36, entrySize, true); };
  section(1, 1, 3, 0, 0, 0x80, sectionNames.length); section(2, 11, 1, 6, 0x08000100, 0x100, 32); section(3, 17, 2, 0, 0, 0x120, 32, 16, 4); section(4, 25, 3, 0, 0, 0xc0, symbolNames.length);
  view.setUint32(0x130, 1, true); view.setUint32(0x134, 0x08000101, true); view.setUint32(0x138, 12, true); view.setUint8(0x13c, 0x12); view.setUint16(0x13e, 2, true);
  return bytes;
}

let agent;
let agentBaseUrl;
async function waitForInstallJob(job, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (job.state === 'running' && Date.now() < deadline) {
    await new Promise(resolveWait => setTimeout(resolveWait, 20));
    job = await (await fetch(`${agentBaseUrl}/api/environment/install-jobs/${job.id}`)).json();
  }
  return job;
}

test.before(async () => {
  configureSerialAdapter(virtualSerialAdapter);
  agent = startServer({ detectAi: false, restoreSerial: false, port: 0 });
  await once(agent, 'listening');
  const address = agent.address();
  assert.equal(typeof address, 'object');
  agentBaseUrl = `http://127.0.0.1:${address.port}`;
});
test.after(async () => {
  await new Promise(resolve => agent.close(resolve));
  configureSerialAdapter(null);
  configureSerialDriverAdapter(null);
  configureFilePickerAdapter(null);
});

test('allows the development and deployed frontend origins', () => {
  assert.equal(isAllowedOrigin('http://localhost:3000'), true);
  assert.equal(isAllowedOrigin('https://sunsgn.github.io'), true);
  assert.equal(isAllowedOrigin('https://example.com'), false);
});

test('keeps Constraint Hub candidate diagnostics disabled without affecting other Agent capabilities', async () => {
  const statusResponse = await fetch(`${agentBaseUrl}/api/constraints/status`);
  assert.equal(statusResponse.status, 200);
  const status = await statusResponse.json();
  assert.equal(status.schemaVersion, 1); assert.equal(status.enabled, false); assert.equal(status.readOnly, true); assert.equal(status.formalRelease, false); assert.equal(status.projectWrites, false);
  const selfTest = await fetch(`${agentBaseUrl}/api/constraints/self-test`, { method: 'POST' });
  assert.equal(selfTest.status, 409); assert.equal((await selfTest.json()).error.code, 'candidate-preview-disabled');
  const importAttempt = await fetch(`${agentBaseUrl}/api/constraints/releases/import`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirmed: true }) });
  assert.equal(importAttempt.status, 503); assert.equal((await importAttempt.json()).error.code, 'local-approval-unavailable');
  assert.equal((await fetch(`${agentBaseUrl}/api/serial/status`)).status, 200);
});

test('allows known loopback AI endpoints', () => {
  assert.equal(validateProxyTarget('http://localhost:11434/v1/chat/completions').port, '11434');
  assert.equal(validateProxyTarget('http://127.0.0.1:1234/v1/models').port, '1234');
});

test('rejects arbitrary, private-network, and credentialed targets', () => {
  assert.throws(() => validateProxyTarget('https://example.com/api'), /not allowed/);
  assert.throws(() => validateProxyTarget('http://192.168.1.10:11434/api'), /not allowed/);
  assert.throws(() => validateProxyTarget('http://user:secret@localhost:11434/api'), /credential-free/);
});

test('keeps the extracted AI proxy route behind the existing target allowlist', async () => {
  const response = await fetch(`${agentBaseUrl}/proxy/https://example.com/api`);
  assert.equal(response.status, 403);
  const error = await response.json();
  assert.equal(error.code, 'FORBIDDEN');
  assert.match(error.message, /not allowed/);
});

test('validates network debugging targets', () => {
  assert.deepEqual(validateHostAndPort('192.168.1.20', 9000), { host: '192.168.1.20', port: 9000 });
  assert.throws(() => validateHostAndPort('bad host', 9000), /Invalid target host/);
  assert.throws(() => validateHostAndPort('localhost', 70000), /between 1 and 65535/);
});

test('decodes text and HEX network payloads', () => {
  assert.equal(decodeNetworkPayload('hello', 'text').toString(), 'hello');
  assert.equal(decodeNetworkPayload('DE AD BE EF', 'hex').toString('hex'), 'deadbeef');
  assert.throws(() => decodeNetworkPayload('ABC', 'hex'), /Invalid HEX/);
});

test('creates shell-free build commands and confines build directories', () => {
  const rootPath = resolve(process.cwd());
  const command = createBuildCommand({ rootPath, system: 'cmake', action: 'build', buildDir: 'build', configuration: 'Release' });
  assert.equal(command.executable, 'cmake');
  assert.deepEqual(command.args.slice(0, 2), ['--build', resolve(rootPath, 'build')]);
  assert.ok(command.args.includes('Release'));
  assert.throws(() => createBuildCommand({ rootPath, system: 'cmake', buildDir: '..' }), /inside the project/);
});

test('parses GCC, Keil, IAR, and MSVC build diagnostics for source navigation', () => {
  assert.deepEqual(parseBuildDiagnostic('src/main.c:42:7: error: unknown identifier'), { file: 'src/main.c', line: 42, column: 7, severity: 'error', message: 'unknown identifier' });
  assert.deepEqual(parseBuildDiagnostic('Drivers\\uart.c(18): warning: #177-D: variable was declared but never referenced'), { file: 'Drivers\\uart.c', line: 18, column: 1, severity: 'warning', message: '#177-D: variable was declared but never referenced' });
  assert.deepEqual(parseBuildDiagnostic('"D:\\fw\\startup.c",123  column 9: Error[Pe020]: identifier is undefined'), { file: 'D:\\fw\\startup.c', line: 123, column: 9, severity: 'error', message: 'identifier is undefined' });
  assert.deepEqual(parseBuildDiagnostic('app.cpp(55,3): error C2065: undeclared identifier'), { file: 'app.cpp', line: 55, column: 3, severity: 'error', message: 'undeclared identifier' });
  assert.equal(parseBuildDiagnostic('region FLASH overflowed by 128 bytes'), null);
});

test('extracts common development tool versions without assuming one vendor', () => {
  assert.equal(extractSoftwareVersion('cmake version 3.30.5'), '3.30.5');
  assert.equal(extractSoftwareVersion('arm-none-eabi-gcc.exe (GNU Arm Embedded Toolchain 13.2.Rel1) 13.2.1'), '13.2.Rel1');
  assert.equal(extractSoftwareVersion('unknown output'), '');
});

test('validates pinned install manifests and rejects unsafe archive paths', () => {
  const manifest = { id: 'test-tool-1.0.0', softwareId: 'test.tool', capabilityId: 'test.tool', name: 'Test', version: '1.0.0', platform: process.platform, architecture: process.arch, sourceUrl: 'https://github.com/example/test/releases/download/v1/test.zip', officialPage: 'https://github.com/example/test', sha256: 'ab'.repeat(32), byteLength: 4, license: 'MIT', requiresLicenseAcceptance: false, archive: 'zip', installSubdirectory: 'test/1.0.0', expectedExecutable: process.platform === 'win32' ? 'node.exe' : 'node', verificationArgs: ['--version'], verifiedAt: '2026-10-14' };
  assert.equal(validateInstallManifest(manifest).id, manifest.id);
  assert.deepEqual(validateArchiveEntries(`${manifest.expectedExecutable}\n`, manifest.expectedExecutable), [manifest.expectedExecutable]);
  assert.throws(() => validateArchiveEntries('../escape.exe\n', 'escape.exe'), /unsafe path/);
  assert.throws(() => validateInstallManifest({ ...manifest, sourceUrl: 'https://example.com/test.zip' }), /allowed official/);
});

test('validates serial session settings', () => {
  assert.deepEqual(validateSerialOptions({ path: 'COM11', baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none', dtr: false, rts: false }), { path: 'COM11', baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none', dtr: false, rts: false, frameMode: 'auto', frameGapMs: 30 });
  assert.throws(() => validateSerialOptions({ path: '', baudRate: 115200 }), /Invalid serial port path/);
  assert.throws(() => validateSerialOptions({ path: 'COM11', baudRate: 0 }), /baud rate/);
});

test('classifies USB serial driver evidence without guessing unknown vendors', () => {
  assert.deepEqual(extractUsbHardwareIdentity(['USB\\VID_1A86&PID_7523\\ABC']), { vendorId: '1A86', productId: '7523', evidence: 'USB\\VID_1A86&PID_7523\\ABC' });
  const missing = classifySerialDriverDevice({ instanceId: 'USB\\VID_1A86&PID_7523\\ABC', friendlyName: 'USB2.0-Serial', problemCode: 28, hardwareIds: ['USB\\VID_1A86&PID_7523'] });
  assert.equal(missing.driverState, 'missing'); assert.equal(missing.recommendation.id, 'wch-usb-serial'); assert.equal(missing.recommendation.automaticDownload, false);
  const unknown = classifySerialDriverDevice({ instanceId: 'USB\\VID_ABCD&PID_0001\\ABC', problemCode: 28, hardwareIds: [] });
  assert.equal(unknown.driverState, 'missing'); assert.equal(unknown.recommendation, null);
  const parsed = parsePnpUtilProblemDevices('Microsoft PnP Utility\r\n\r\nInstance ID: USB\\VID_10C4&PID_EA60\\0001\r\nDevice Description: CP210x\r\nProblem Code: 28\r\nHardware IDs: USB\\VID_10C4&PID_EA60\r\n', 28);
  assert.equal(parsed.length, 1); assert.equal(parsed[0].instanceId, 'USB\\VID_10C4&PID_EA60\\0001'); assert.ok(parsed[0].hardwareIds.includes('USB\\VID_10C4&PID_EA60'));
});

test('diagnoses, installs, and rescans a selected Windows serial INF', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'embedkit-serial-driver-')), infPath = join(directory, 'wch-test.inf'); let installed = false, installedPath = '';
  await writeFile(infPath, '[Version]\nSignature="$Windows NT$"\n', 'utf8');
  configureSerialDriverAdapter({
    platform: 'win32',
    scan: async () => [{ instanceId: 'USB\\VID_1A86&PID_7523\\TEST', friendlyName: 'USB2.0-Serial', manufacturer: 'wch.cn', deviceClass: 'Ports', status: installed ? 'OK' : 'Error', problemCode: installed ? 0 : 28, hardwareIds: ['USB\\VID_1A86&PID_7523'] }],
    install: async path => { installedPath = path; installed = true; },
  });
  configureFilePickerAdapter({ select: async () => ({ path: infPath }) });
  try {
    const diagnosis = await (await fetch(`${agentBaseUrl}/api/serial/drivers`)).json();
    assert.equal(diagnosis.supported, true); assert.equal(diagnosis.devices[0].driverState, 'missing'); assert.equal(diagnosis.devices[0].recommendation.vendor, '南京沁恒微电子');
    const selected = await (await fetch(`${agentBaseUrl}/api/files/select`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'file' }) })).json();
    const unconfirmed = await fetch(`${agentBaseUrl}/api/serial/drivers/install`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selectionId: selected.selectionId }) });
    assert.equal(unconfirmed.status, 400); assert.equal(installed, false);
    const response = await fetch(`${agentBaseUrl}/api/serial/drivers/install`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selectionId: selected.selectionId, confirmed: true }) });
    assert.equal(response.status, 200);
    const result = await response.json(); assert.equal(result.state, 'completed'); assert.equal(result.selectedFile, 'wch-test.inf'); assert.equal(result.before.devices[0].driverState, 'missing'); assert.equal(result.after.devices[0].driverState, 'ready'); assert.equal(installedPath, infPath); assert.equal(result.evidence.arguments.includes(infPath), false);
  } finally { configureSerialDriverAdapter(null); configureFilePickerAdapter(null); await rm(directory, { recursive: true, force: true }); }
});

test('groups byte-at-a-time serial input into complete lines', () => {
  const session = { frameMode: 'auto', frameGapMs: 30, rxBuffer: Buffer.alloc(0), rxTimer: null, events: [], lastEventId: 0, rxBytes: 0, txBytes: 0 };
  for (const byte of Buffer.from('[methane] start ok\r\n')) receiveSerialData(session, Buffer.from([byte]));
  assert.equal(session.events.length, 1);
  assert.equal(session.events[0].text, '[methane] start ok');
  assert.equal(session.rxBytes, Buffer.byteLength('[methane] start ok\r\n'));
  assert.equal(session.rxTimer, null);
});

test('flushes serial input without a line ending after the idle gap', async () => {
  const session = { frameMode: 'auto', frameGapMs: 5, rxBuffer: Buffer.alloc(0), rxTimer: null, events: [], lastEventId: 0, rxBytes: 0, txBytes: 0 };
  for (const byte of Buffer.from('tx ok socket=0 len=111')) receiveSerialData(session, Buffer.from([byte]));
  assert.equal(session.events.length, 0);
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(session.events.length, 1);
  assert.equal(session.events[0].text, 'tx ok socket=0 len=111');
  assert.equal(session.rxBytes, Buffer.byteLength('tx ok socket=0 len=111'));
});

test('lists serial ports through the local agent', async () => {
  const response = await fetch(`${agentBaseUrl}/api/serial/ports`);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.ok(Array.isArray(result.ports));
  assert.equal(result.ports[0].path, 'VIRTUAL0');
});

test('runs a complete virtual serial session through the Local Agent API', async () => {
  const createdResponse = await fetch(`${agentBaseUrl}/api/serial/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: 'VIRTUAL0', baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none', dtr: false, rts: false, frameMode: 'raw' }) });
  assert.equal(createdResponse.status, 201);
  const created = await createdResponse.json();
  assert.equal(created.state, 'connected');

  const sendResponse = await fetch(`${agentBaseUrl}/api/serial/sessions/${created.id}/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ encoding: 'hex', data: 'DE AD BE EF' }) });
  assert.equal(sendResponse.status, 200);
  const current = await (await fetch(`${agentBaseUrl}/api/serial/sessions/${created.id}`)).json();
  assert.equal(current.txBytes, 4);
  assert.equal(current.rxBytes, 4);
  assert.ok(current.events.some(event => event.direction === 'tx' && event.hex === 'DE AD BE EF'));
  assert.ok(current.events.some(event => event.direction === 'rx' && event.hex === 'DE AD BE EF'));

  const signals = await fetch(`${agentBaseUrl}/api/serial/sessions/${created.id}/signals`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dtr: true, rts: true }) });
  assert.equal(signals.status, 200);
  const config = await fetch(`${agentBaseUrl}/api/serial/sessions/${created.id}/config`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ baudRate: 921600 }) });
  assert.equal(config.status, 200);
  assert.equal((await config.json()).baudRate, 921600);

  const closed = await fetch(`${agentBaseUrl}/api/serial/sessions/${created.id}`, { method: 'DELETE' });
  assert.equal(closed.status, 200);
});

test('keeps a Local Agent serial session connected when optional control signals are unsupported', async () => {
  const unsupportedSignalsAdapter = {
    list: async () => [{ path: 'NO_SIGNALS', manufacturer: 'EmbedKit' }],
    create: options => {
      const port = new VirtualSerialPort(options);
      port.set = (_signals, callback) => queueMicrotask(() => callback(new Error('control signals unsupported')));
      return port;
    },
  };
  configureSerialAdapter(unsupportedSignalsAdapter);
  try {
    const response = await fetch(`${agentBaseUrl}/api/serial/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: 'NO_SIGNALS', baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none', dtr: true, rts: false, frameMode: 'raw' }) });
    assert.equal(response.status, 201);
    const session = await response.json();
    assert.equal(session.state, 'connected');
    assert.ok(session.events.some(event => event.text.includes('控制信号未应用')));
    await fetch(`${agentBaseUrl}/api/serial/sessions/${session.id}`, { method: 'DELETE' });
  } finally {
    configureSerialAdapter(virtualSerialAdapter);
  }
});

test('reports local agent version and capabilities', async () => {
  const response = await fetch(`${agentBaseUrl}/api/agent/status`);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.version, '1.2.2');
  assert.equal(result.protocolVersion, 1);
  assert.ok(result.capabilities.includes('session-restore'));
  assert.ok(result.capabilities.includes('network-session-restore'));
  assert.ok(result.capabilities.includes('structured-errors'));
  assert.ok(result.capabilities.includes('project-build'));
  assert.ok(result.capabilities.includes('local-picker'));
  assert.ok(result.capabilities.includes('local-file-read'));
  assert.ok(result.capabilities.includes('elf-analysis'));
  assert.ok(result.capabilities.includes('software-environment'));
  assert.ok(result.capabilities.includes('software-installation'));
  assert.ok(result.capabilities.includes('constraint-plan-v1'));
  assert.ok(result.capabilities.includes('constraint-recovery-v1'));
  assert.ok(result.capabilities.includes('serial-driver-diagnostics'));
  assert.equal(result.capabilities.includes('serial-driver-installation'), process.platform === 'win32');
  assert.ok(result.capabilities.includes('part-source-status'));
  assert.ok(result.capabilities.includes('part-details-online'));
  assert.ok(result.capabilities.includes('part-document-read'));
  assert.equal(result.capabilities.includes('constraint-hub-package-import'), false);
  assert.equal(response.headers.get('x-embedkit-protocol'), '1');
});

test('reports bounded online part-source capabilities without claiming parametric search', async () => {
  const response = await fetch(`${agentBaseUrl}/api/parts/sources`);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.limits.automaticPdfDownload, false);
  assert.equal(result.limits.parametricSearch, false);
  assert.ok(result.sources.some(source => source.kind === 'manufacturer' && source.authoritative));
  assert.ok(result.sources.every(source => Array.isArray(source.capabilities) && typeof source.dataScope === 'string'));
});

test('extracts classified PDF links only from registered official domains', () => {
  const adapter = { name: 'Example Semiconductor', domains: ['example.com'] };
  const html = '<a href="/docs/SAFE100-datasheet.pdf">SAFE100 data sheet</a><a href="https://docs.example.com/guides/UG100.pdf">SAFE100 user guide</a><a href="https://evil.example.net/SAFE100.pdf">application note</a><a href="/products/SAFE100">SAFE100 product</a>';
  const result = extractOfficialDocuments(html, 'https://www.example.com/products', adapter, 'SAFE100');
  assert.deepEqual(result.documents.map(item => item.kind), ['datasheet', 'user-guide']);
  assert.ok(result.documents.every(item => item.authoritative && item.url.startsWith('https://')));
  assert.deepEqual(result.pages, ['https://www.example.com/products/SAFE100']);
});

test('discovers bounded official PDFs through the Local Agent endpoint', async () => {
  configurePartDocumentFetcher(async page => ({ finalUrl: page, html: '<a href="/lit/ds/symlink/tcan1042.pdf">TCAN1042 datasheet</a><a href="/lit/ug/tcan1042-user-guide.pdf">TCAN1042 user guide</a>' }));
  try {
    const response = await fetch(`${agentBaseUrl}/api/parts/documents?part=TCAN1042&manufacturer=Texas%20Instruments`), result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.schemaVersion, 1);
    assert.deepEqual(result.documents.map(item => item.kind), ['datasheet', 'user-guide']);
    assert.equal(result.limits.maxDocuments, 24);
  } finally { configurePartDocumentFetcher(null); }
});

test('reads a validated official PDF as bounded binary content', async () => {
  const pdf = Buffer.from('%PDF-1.4\ncontrolled test document\n%%EOF');
  configurePartDocumentBinaryFetcher(async url => ({ bytes: pdf, finalUrl: url }));
  try {
    assert.throws(() => validateOfficialPartDocumentUrl('https://example.com/manual.pdf'), /registered manufacturer/);
    const source = 'https://www.ti.com/lit/ds/symlink/tcan1042.pdf';
    const response = await fetch(`${agentBaseUrl}/api/parts/document-content?url=${encodeURIComponent(source)}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/pdf');
    assert.equal(response.headers.get('x-embedkit-source-url'), source);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), pdf);
  } finally { configurePartDocumentBinaryFetcher(null); }
});

test('detects installed development software with bounded structured results', async () => {
  const response = await fetch(`${agentBaseUrl}/api/environment/installations`), result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.schemaVersion, 1);
  assert.equal(typeof result.platform, 'string');
  assert.ok(result.installations.some(item => item.capabilityId === 'runtime.node' && item.available && item.version));
  assert.ok(result.installations.every(item => typeof item.durationMs === 'number' && item.rawVersion.length <= 500));
});

test('returns structured installation job route errors after route extraction', async () => {
  const missingId = '00000000-0000-0000-0000-000000000000';
  const missing = await fetch(`${agentBaseUrl}/api/environment/install-jobs/${missingId}`);
  assert.equal(missing.status, 404);
  const missingError = await missing.json();
  assert.equal(missingError.code, 'NOT_FOUND');
  assert.equal(missingError.message, 'Installation job not found');
  const unsupported = await fetch(`${agentBaseUrl}/api/environment/install-jobs/${missingId}`, { method: 'POST' });
  assert.equal(unsupported.status, 404);
  const unsupportedError = await unsupported.json();
  assert.equal(unsupportedError.code, 'NOT_FOUND');
  assert.equal(unsupportedError.message, 'Installation job not found');
});

test('installs a pinned portable tool only inside a user-selected directory and verifies it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'embedkit-install-root-')), archiveBytes = Buffer.from('controlled-test-archive'), executableName = process.platform === 'win32' ? 'node.exe' : 'node';
  const manifest = { id: 'test-node-1.0.0', softwareId: 'test.node', capabilityId: 'test.node', name: 'Test Node', version: '1.0.0', platform: process.platform, architecture: process.arch, sourceUrl: 'https://github.com/example/test/releases/download/v1/test.zip', officialPage: 'https://github.com/example/test', sha256: createHash('sha256').update(archiveBytes).digest('hex'), byteLength: archiveBytes.length, license: 'MIT', requiresLicenseAcceptance: false, archive: 'zip', installSubdirectory: 'test-node/1.0.0', expectedExecutable: executableName, verificationArgs: ['--version'], verifiedAt: '2026-10-14' };
  configureInstallManifestRegistry([manifest]);
  configureSoftwareInstallerAdapter({ download: async (job, selected, destination) => { await writeFile(destination, archiveBytes); job.progress = 70; return { byteLength: archiveBytes.length, sha256: selected.sha256 }; }, extract: async (_job, _selected, _archive, target) => { await copyFile(process.execPath, join(target, executableName)); } });
  configureFilePickerAdapter({ select: async () => ({ path: directory }) });
  try {
    const selected = await (await fetch(`${agentBaseUrl}/api/files/select`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'directory' }) })).json();
    const createdResponse = await fetch(`${agentBaseUrl}/api/environment/install-jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ manifestId: manifest.id, directorySelectionId: selected.selectionId }) });
    assert.equal(createdResponse.status, 202); let job = await createdResponse.json();
    job = await waitForInstallJob(job);
    assert.equal(job.state, 'passed', JSON.stringify(job, null, 2)); assert.equal(job.progress, 100); assert.equal(job.installation.capabilityId, 'test.node');
    assert.equal((await stat(join(directory, 'test-node', '1.0.0', executableName))).isFile(), true);
    assert.equal((await fetch(`${agentBaseUrl}/api/environment/install-jobs/${job.id}`, { method: 'DELETE' })).status, 409);
    const unsupported = await fetch(`${agentBaseUrl}/api/environment/install-jobs/${job.id}`, { method: 'POST' });
    assert.equal(unsupported.status, 405);
    assert.equal((await unsupported.json()).code, 'METHOD_NOT_ALLOWED');
  } finally {
    configureInstallManifestRegistry(null); configureSoftwareInstallerAdapter(null); configureFilePickerAdapter(null); await rm(directory, { recursive: true, force: true });
  }
});

test('removes only the new installation target when verified installation fails', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'embedkit-install-failure-')), archiveBytes = Buffer.from('controlled-test-archive');
  const manifest = { id: 'test-failure-1.0.0', softwareId: 'test.failure', capabilityId: 'test.failure', name: 'Test Failure', version: '1.0.0', platform: process.platform, architecture: process.arch, sourceUrl: 'https://github.com/example/test/releases/download/v1/test.zip', officialPage: 'https://github.com/example/test', sha256: createHash('sha256').update(archiveBytes).digest('hex'), byteLength: archiveBytes.length, license: 'MIT', requiresLicenseAcceptance: false, archive: 'zip', installSubdirectory: 'test-failure/1.0.0', expectedExecutable: process.platform === 'win32' ? 'tool.exe' : 'tool', verificationArgs: ['--version'], verifiedAt: '2026-10-14' };
  configureInstallManifestRegistry([manifest]);
  configureSoftwareInstallerAdapter({ download: async (_job, selected, destination) => { await writeFile(destination, archiveBytes); return { byteLength: archiveBytes.length, sha256: selected.sha256 }; }, extract: async () => { throw new Error('Controlled extraction failure'); } });
  configureFilePickerAdapter({ select: async () => ({ path: directory }) });
  try {
    const selected = await (await fetch(`${agentBaseUrl}/api/files/select`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'directory' }) })).json();
    let job = await (await fetch(`${agentBaseUrl}/api/environment/install-jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ manifestId: manifest.id, directorySelectionId: selected.selectionId }) })).json();
    job = await waitForInstallJob(job);
    assert.equal(job.state, 'failed'); assert.match(job.error, /Controlled extraction failure/);
    await assert.rejects(stat(join(directory, 'test-failure', '1.0.0')), { code: 'ENOENT' });
    await assert.rejects(stat(join(directory, 'test-failure')), { code: 'ENOENT' });
    assert.equal((await stat(directory)).isDirectory(), true);
  } finally {
    configureInstallManifestRegistry(null); configureSoftwareInstallerAdapter(null); configureFilePickerAdapter(null); await rm(directory, { recursive: true, force: true });
  }
});

test('cancels between installation stages and removes task-created directories', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'embedkit-install-cancel-')), archiveBytes = Buffer.from('controlled-test-archive'); let releaseExtract;
  const manifest = { id: 'test-cancel-1.0.0', softwareId: 'test.cancel', capabilityId: 'test.cancel', name: 'Test Cancel', version: '1.0.0', platform: process.platform, architecture: process.arch, sourceUrl: 'https://github.com/example/test/releases/download/v1/test.zip', officialPage: 'https://github.com/example/test', sha256: createHash('sha256').update(archiveBytes).digest('hex'), byteLength: archiveBytes.length, license: 'MIT', requiresLicenseAcceptance: false, archive: 'zip', installSubdirectory: 'test-cancel/1.0.0', expectedExecutable: process.platform === 'win32' ? 'tool.exe' : 'tool', verificationArgs: ['--version'], verifiedAt: '2026-10-14' };
  configureInstallManifestRegistry([manifest]);
  configureSoftwareInstallerAdapter({ download: async (_job, selected, destination) => { await writeFile(destination, archiveBytes); return { byteLength: archiveBytes.length, sha256: selected.sha256 }; }, extract: async () => new Promise(resolveExtract => { releaseExtract = resolveExtract; }) });
  configureFilePickerAdapter({ select: async () => ({ path: directory }) });
  try {
    const selected = await (await fetch(`${agentBaseUrl}/api/files/select`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'directory' }) })).json();
    let job = await (await fetch(`${agentBaseUrl}/api/environment/install-jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ manifestId: manifest.id, directorySelectionId: selected.selectionId }) })).json();
    for (let attempt = 0; attempt < 100 && typeof releaseExtract !== 'function'; attempt += 1) await new Promise(resolveWait => setTimeout(resolveWait, 10));
    assert.equal(typeof releaseExtract, 'function');
    const cancelResponse = await fetch(`${agentBaseUrl}/api/environment/install-jobs/${job.id}`, { method: 'DELETE' }); assert.equal(cancelResponse.status, 202); releaseExtract();
    job = await waitForInstallJob(job);
    assert.equal(job.state, 'cancelled'); await assert.rejects(stat(join(directory, 'test-cancel')), { code: 'ENOENT' });
  } finally {
    releaseExtract?.(); configureInstallManifestRegistry(null); configureSoftwareInstallerAdapter(null); configureFilePickerAdapter(null); await rm(directory, { recursive: true, force: true });
  }
});

test('opens a controlled system picker and validates the selected path type', async () => {
  configureFilePickerAdapter({ select: async ({ kind }) => kind === 'directory' ? { path: process.cwd() } : { cancelled: true } });
  try {
    const selectedResponse = await fetch(`${agentBaseUrl}/api/files/select`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'directory', path: 'C:\\must-not-be-used' }) });
    assert.equal(selectedResponse.status, 200);
    const selected = await selectedResponse.json();
    assert.equal(selected.cancelled, false);
    assert.equal(selected.path, resolve(process.cwd()));
    assert.equal(selected.kind, 'directory');

    const cancelledResponse = await fetch(`${agentBaseUrl}/api/files/select`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'file' }) });
    assert.deepEqual(await cancelledResponse.json(), { cancelled: true, kind: 'file' });

    const invalidResponse = await fetch(`${agentBaseUrl}/api/files/select`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'device' }) });
    assert.equal(invalidResponse.status, 400);
    assert.equal((await invalidResponse.json()).code, 'INVALID_REQUEST');
  } finally { configureFilePickerAdapter(null); }
});

test('browses local directories through opaque in-page nodes', async () => {
  const startResponse = await fetch(`${agentBaseUrl}/api/files/directory-browser/sessions`, { method: 'POST' });
  assert.equal(startResponse.status, 201);
  const session = await startResponse.json();
  assert.match(session.sessionId, /^[0-9a-f-]{36}$/i);
  assert.ok(session.roots.length >= 1);
  assert.match(session.roots[0].nodeId, /^[0-9a-f-]{36}$/i);
  const listingResponse = await fetch(`${agentBaseUrl}/api/files/directory-browser/nodes/${session.roots[0].nodeId}`);
  assert.equal(listingResponse.status, 200);
  const listing = await listingResponse.json();
  assert.equal(listing.current.nodeId, session.roots[0].nodeId);
  assert.ok(listing.directories.length <= listing.maxEntries);
  const closeResponse = await fetch(`${agentBaseUrl}/api/files/directory-browser/sessions/${session.sessionId}`, { method: 'DELETE' });
  assert.deepEqual(await closeResponse.json(), { closed: true });
});

test('creates and safely rolls back a local project root through the Agent API', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'embedkit-project-api-'));
  configureFilePickerAdapter({ select: async () => ({ path: parent }) });
  try {
    const selected = await (await fetch(`${agentBaseUrl}/api/files/select`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'directory' }) })).json();
    const createResponse = await fetch(`${agentBaseUrl}/api/projects/directories`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ parentSelectionId: selected.selectionId, name: 'motor-controller' }) });
    assert.equal(createResponse.status, 201);
    const created = await createResponse.json();
    assert.equal(created.path, join(parent, 'motor-controller'));
    assert.ok(created.selectionId);
    assert.equal((await stat(created.path)).isDirectory(), true);

    const installResponse = await fetch(`${agentBaseUrl}/api/projects/constraints/install`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selectionId: created.selectionId }) });
    assert.equal(installResponse.status, 201);
    const installation = await installResponse.json();
    assert.match(installation.packageDigest, /^[a-f0-9]{64}$/);
    assert.equal((await stat(join(created.path, '.ai-engineering', 'RULES_INDEX.md'))).isFile(), true);

    const conflict = await fetch(`${agentBaseUrl}/api/projects/directories`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ parentSelectionId: selected.selectionId, name: 'MOTOR-CONTROLLER' }) });
    assert.equal(conflict.status, 400);

    const constraintRollback = await fetch(`${agentBaseUrl}/api/projects/constraints/installations/${installation.operationId}`, { method: 'DELETE' });
    assert.equal(constraintRollback.status, 200);
    const rollback = await fetch(`${agentBaseUrl}/api/projects/directories/${created.operationId}`, { method: 'DELETE' });
    assert.equal(rollback.status, 200);
    assert.deepEqual(await rollback.json(), { rolledBack: true });
    await assert.rejects(stat(created.path), { code: 'ENOENT' });
  } finally { configureFilePickerAdapter(null); await rm(parent, { recursive: true, force: true }); }
});

test('imports one merged .ai rule file without changing project-owned sources', async () => {
  const project = await mkdtemp(join(tmpdir(), 'embedkit-constraint-entry-api-'));
  const original = '# Existing project rules\r\n\r\nKeep this text.\r\n';
  await writeFile(join(project, 'AGENTS.md'), original);
  configureFilePickerAdapter({ select: async () => ({ path: project }) });
  try {
    const selected = await (await fetch(`${agentBaseUrl}/api/files/select`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'directory' }) })).json();
    const response = await fetch(`${agentBaseUrl}/api/projects/constraints/install`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selectionId: selected.selectionId, entryOnly: true }) });
    assert.equal(response.status, 201);
    const installation = await response.json();
    assert.equal(installation.mode, 'entry-only');
    assert.deepEqual((await readdir(project)).sort(), ['.ai', 'AGENTS.md']);
    assert.equal(await readFile(join(project, 'AGENTS.md'), 'utf8'), original);
    const merged = await readFile(join(project, '.ai', 'MERGED_CONSTRAINTS.md'), 'utf8');
    assert.match(merged, /# Existing project rules[\s\S]*Keep this text\./);
    assert.match(merged, /项目专属约束（PROJECT-OWNED）/);
    assert.match(merged, /EmbedKit 通用约束（EMBEDKIT-GENERAL）/);
    assert.match(merged, /合并与冲突规则（MERGE）/);
    assert.doesNotMatch(merged, /\.ai-engineering\//);

    const rollback = await fetch(`${agentBaseUrl}/api/projects/constraints/installations/${installation.operationId}`, { method: 'DELETE' });
    assert.equal(rollback.status, 200);
    assert.equal(await readFile(join(project, 'AGENTS.md'), 'utf8'), original);
    assert.deepEqual(await readdir(project), ['AGENTS.md']);
  } finally { configureFilePickerAdapter(null); await rm(project, { recursive: true, force: true }); }
});

test('audits an authorized project without changing files or exposing its local path', async () => {
  const project = await mkdtemp(join(tmpdir(), 'embedkit-constraint-audit-api-'));
  const instructions = '# Existing project instructions\n';
  await writeFile(join(project, 'AGENTS.md'), instructions);
  configureFilePickerAdapter({ select: async () => ({ path: project }) });
  try {
    const selected = await (await fetch(`${agentBaseUrl}/api/files/select`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'directory' }) })).json();
    const response = await fetch(`${agentBaseUrl}/api/projects/constraints/audits`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selectionId: selected.selectionId }) });
    assert.equal(response.status, 201);
    const audit = await response.json();
    assert.equal(audit.schema, 'embedkit.constraint-project-audit');
    assert.equal(audit.schemaVersion, 1);
    assert.equal(audit.tool.name, 'embedkit-local-agent');
    assert.equal(JSON.stringify(audit).includes(project), false);
    assert.deepEqual(await readdir(project), ['AGENTS.md']);
    assert.equal(await readFile(join(project, 'AGENTS.md'), 'utf8'), instructions);

    const fetched = await fetch(`${agentBaseUrl}/api/projects/constraints/audits/${audit.auditId}`);
    assert.equal(fetched.status, 200);
    assert.deepEqual(await fetched.json(), audit);

    const unauthorizedResponse = await fetch(`${agentBaseUrl}/api/projects/constraints/audits`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selectionId: 'not-authorized', path: project }) });
    assert.equal(unauthorizedResponse.status, 403);
    const unauthorized = await unauthorizedResponse.json();
    assert.equal(unauthorized.code, 'SELECTION_NOT_AUTHORIZED');
    assert.equal(unauthorized.message.includes(project), false);
  } finally { configureFilePickerAdapter(null); await rm(project, { recursive: true, force: true }); }
});

test('creates and retrieves a bounded read-only constraint integration plan', async () => {
  const project = await mkdtemp(join(tmpdir(), 'embedkit-constraint-plan-api-')), operationState = await mkdtemp(join(tmpdir(), 'embedkit-constraint-operation-api-'));
  process.env.EMBEDKIT_CONSTRAINT_OPERATION_ROOT = operationState;
  const instructions = '# Existing private project instructions\n';
  await writeFile(join(project, 'AGENTS.md'), instructions);
  configureFilePickerAdapter({ select: async () => ({ path: project }) });
  try {
    const selected = await (await fetch(`${agentBaseUrl}/api/files/select`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'directory' }) })).json();
    const audit = await (await fetch(`${agentBaseUrl}/api/projects/constraints/audits`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selectionId: selected.selectionId }) })).json();
    const catalogResponse = await fetch(`${agentBaseUrl}/api/projects/constraints/adapters`), catalog = await catalogResponse.json();
    assert.equal(catalogResponse.status, 200);
    assert.equal(catalog.schema, 'embedkit.constraint-adapter-catalog');
    assert.ok(catalog.adapters.some(adapter => adapter.id === 'codex-project-instructions'));
    const response = await fetch(`${agentBaseUrl}/api/projects/constraints/plans`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ auditId: audit.auditId, adapterIds: ['codex-project-instructions'] }) });
    assert.equal(response.status, 201);
    const plan = await response.json();
    assert.equal(plan.schema, 'embedkit.constraint-integration-plan');
    assert.equal(plan.status, 'awaiting-approval');
    assert.match(plan.planDigest, /^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(plan).includes(project), false);
    assert.equal(JSON.stringify(plan).includes('Existing private project instructions'), false);
    assert.equal(await readFile(join(project, 'AGENTS.md'), 'utf8'), instructions);
    const fetched = await fetch(`${agentBaseUrl}/api/projects/constraints/plans/${plan.planId}`);
    assert.equal(fetched.status, 200);
    assert.deepEqual(await fetched.json(), plan);
    const approvalResponse = await fetch(`${agentBaseUrl}/api/projects/constraints/plans/${plan.planId}/approvals`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ planDigest: plan.planDigest }) });
    assert.equal(approvalResponse.status, 201);
    const approval = await approvalResponse.json();
    const operationResponse = await fetch(`${agentBaseUrl}/api/projects/constraints/operations`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ planId: plan.planId, approvalId: approval.approvalId, idempotencyKey: 'proxy-operation-key-0001' }) });
    assert.equal(operationResponse.status, 201);
    const operation = await operationResponse.json();
    assert.equal(operation.state, 'completed');
    assert.equal(JSON.stringify(operation).includes(project), false);
    assert.equal(await readFile(join(project, 'AGENTS.md'), 'utf8'), instructions);
    assert.match(await readFile(join(project, '.ai', 'MERGED_CONSTRAINTS.md'), 'utf8'), /Existing private project instructions/);
    const operationFetched = await fetch(`${agentBaseUrl}/api/projects/constraints/operations/${operation.operationId}`);
    assert.deepEqual(await operationFetched.json(), operation);
    const rollbackResponse = await fetch(`${agentBaseUrl}/api/projects/constraints/operations/${operation.operationId}/rollback`, { method: 'POST' });
    assert.equal(rollbackResponse.status, 200);
    assert.equal((await rollbackResponse.json()).state, 'rolled-back');
    assert.equal(await readFile(join(project, 'AGENTS.md'), 'utf8'), instructions);
    assert.deepEqual(await readdir(project), ['AGENTS.md']);
  } finally { configureFilePickerAdapter(null); delete process.env.EMBEDKIT_CONSTRAINT_OPERATION_ROOT; await rm(project, { recursive: true, force: true }); await rm(operationState, { recursive: true, force: true }); }
});

test('reads selected files only through bounded revocable selection tokens', async () => {
  const selectedPath = resolve(import.meta.dirname, 'package.json');
  configureFilePickerAdapter({ select: async () => ({ path: selectedPath }) });
  try {
    const selectedResponse = await fetch(`${agentBaseUrl}/api/files/select`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'file' }) });
    assert.equal(selectedResponse.status, 200);
    const selected = await selectedResponse.json();
    assert.ok(selected.selectionId);
    assert.equal(selected.path, selectedPath);

    const metadataResponse = await fetch(`${agentBaseUrl}/api/files/selections/${selected.selectionId}`);
    assert.equal(metadataResponse.status, 200);
    const metadata = await metadataResponse.json();
    assert.equal(metadata.name, 'package.json');
    assert.equal(metadata.path, undefined);

    const chunkResponse = await fetch(`${agentBaseUrl}/api/files/selections/${selected.selectionId}/chunk?offset=0&length=32`);
    assert.equal(chunkResponse.status, 200);
    const chunk = await chunkResponse.json();
    assert.equal(chunk.byteLength, 32);
    assert.match(Buffer.from(chunk.data, 'base64').toString('utf8'), /^\s*\{/);

    const oversized = await fetch(`${agentBaseUrl}/api/files/selections/${selected.selectionId}/chunk?length=${256 * 1024 + 1}`);
    assert.equal(oversized.status, 400);
    const nonElf = await fetch(`${agentBaseUrl}/api/elf/analyze/${selected.selectionId}`);
    assert.equal(nonElf.status, 400);
    assert.match((await nonElf.json()).message, /ELF signature/);
    const revoked = await fetch(`${agentBaseUrl}/api/files/selections/${selected.selectionId}`, { method: 'DELETE' });
    assert.deepEqual(await revoked.json(), { revoked: true });
    assert.equal((await fetch(`${agentBaseUrl}/api/files/selections/${selected.selectionId}`)).status, 400);
  } finally { configureFilePickerAdapter(null); }
});

test('analyzes authorized ELF symbols and resolves a Thumb fault address after revoking the file token', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'embedkit-elf-')), selectedPath = join(directory, 'app.axf');
  await writeFile(selectedPath, elfWithMainSymbol());
  configureFilePickerAdapter({ select: async () => ({ path: selectedPath }) });
  try {
    const selected = await (await fetch(`${agentBaseUrl}/api/files/select`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'file' }) })).json();
    const analyzedResponse = await fetch(`${agentBaseUrl}/api/elf/analyze/${selected.selectionId}`), analyzed = await analyzedResponse.json();
    assert.equal(analyzedResponse.status, 200); assert.equal(analyzed.namedSymbolCount, 1); assert.ok(analyzed.analysisId); assert.match(analyzed.sha256, /^[0-9a-f]{64}$/); assert.equal(analyzed.symbols, undefined);
    await fetch(`${agentBaseUrl}/api/files/selections/${selected.selectionId}`, { method: 'DELETE' });
    const lookupResponse = await fetch(`${agentBaseUrl}/api/elf/analyses/${analyzed.analysisId}/lookup?address=0x08000109`), lookup = await lookupResponse.json();
    assert.equal(lookupResponse.status, 200); assert.equal(lookup.match, 'inside-symbol'); assert.equal(lookup.symbol.name, 'main'); assert.equal(lookup.symbol.offset, '0x8'); assert.equal(lookup.thumbBitCleared, true);
    assert.equal((await fetch(`${agentBaseUrl}/api/elf/analyses/${analyzed.analysisId}/lookup?address=main%2B4`)).status, 400);
    const comparisonResponse = await fetch(`${agentBaseUrl}/api/elf/analyses/${analyzed.analysisId}/symbol-comparison?baseline=${analyzed.analysisId}`), comparison = await comparisonResponse.json();
    assert.equal(comparisonResponse.status, 200); assert.equal(comparison.compatible, true); assert.equal(comparison.summary.compared, 1); assert.equal(comparison.summary.totalChangedRows, 0); assert.equal(comparison.rowsComplete, true);
    assert.equal((await fetch(`${agentBaseUrl}/api/elf/analyses/${analyzed.analysisId}/symbol-comparison?baseline=invalid`)).status, 400);
    const disassemblyResponse = await fetch(`${agentBaseUrl}/api/elf/analyses/${analyzed.analysisId}/disassemble?address=0x08000109&before=16&after=32`), disassembly = await disassemblyResponse.json();
    assert.equal(disassemblyResponse.status, 200); assert.equal(typeof disassembly.available, 'boolean'); assert.ok(Array.isArray(disassembly.instructions)); assert.ok(Array.isArray(disassembly.warnings));
    assert.equal((await fetch(`${agentBaseUrl}/api/elf/analyses/${analyzed.analysisId}/disassemble?address=main%2B4`)).status, 400);
  } finally { configureFilePickerAdapter(null); await rm(directory, { recursive: true, force: true }); }
});

test('detects a local project build environment', async () => {
  const response = await fetch(`${agentBaseUrl}/api/build/detect`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rootPath: resolve(process.cwd()) }) });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.rootPath, resolve(process.cwd()));
  assert.ok(Array.isArray(result.tools));
});

test('runs and reports a build job lifecycle without invoking a shell', async () => {
  const createdResponse = await fetch(`${agentBaseUrl}/api/build/jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rootPath: resolve(process.cwd()), system: 'cmake', action: 'build', toolPath: 'embedkit-tool-that-does-not-exist' }) });
  assert.equal(createdResponse.status, 201);
  const created = await createdResponse.json();
  let current = created;
  for (let attempt = 0; attempt < 30 && current.state === 'running'; attempt += 1) { await new Promise(resolveWait => setTimeout(resolveWait, 20)); current = await (await fetch(`${agentBaseUrl}/api/build/jobs/${created.id}`)).json(); }
  assert.equal(current.state, 'failed');
  assert.ok(current.events.some(event => /does-not-exist|ENOENT/i.test(event.text)));
  const listed = await (await fetch(`${agentBaseUrl}/api/build/jobs`)).json();
  assert.ok(listed.jobs.some(job => job.id === created.id));
  const unsupported = await fetch(`${agentBaseUrl}/api/build/jobs/${created.id}`, { method: 'POST' });
  assert.equal(unsupported.status, 405);
  assert.equal((await unsupported.json()).code, 'METHOD_NOT_ALLOWED');
  const missing = await fetch(`${agentBaseUrl}/api/build/jobs/00000000-0000-0000-0000-000000000000`, { method: 'POST' });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'NOT_FOUND');
});

test('authorizes only unchanged artifacts discovered inside a completed build directory', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'embedkit-build-artifact-')), artifactPath = join(directory, 'app.elf');
  try {
    await writeFile(artifactPath, elfWithMainSymbol()); const info = await stat(artifactPath);
    const job = { buildPath: directory, artifacts: [{ name: 'app.elf', path: artifactPath, type: 'elf', size: info.size, modifiedAt: info.mtime.toISOString() }] };
    const selected = await authorizeBuildArtifact(job, 0);
    assert.ok(selected.selectionId); assert.equal(selected.name, 'app.elf');
    const hash = await hashBuildArtifact(job, 0);
    assert.equal(hash.algorithm, 'sha256'); assert.equal(hash.digest, createHash('sha256').update(elfWithMainSymbol()).digest('hex'));
    const metadata = await (await fetch(`${agentBaseUrl}/api/files/selections/${selected.selectionId}`)).json();
    assert.equal(metadata.name, 'app.elf'); assert.equal(metadata.path, undefined);
    await writeFile(artifactPath, Buffer.concat([elfWithMainSymbol(), Buffer.from([0])]));
    await assert.rejects(authorizeBuildArtifact(job, 0), /changed after discovery/);
    await assert.rejects(authorizeBuildArtifact({ buildPath: directory, artifacts: [{ ...job.artifacts[0], path: resolve(directory, '..', 'outside.elf') }] }, 0), /outside/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('returns structured recoverable API errors', async () => {
  const response = await fetch(`${agentBaseUrl}/api/network/sessions/00000000-0000-0000-0000-000000000000`);
  assert.equal(response.status, 404);
  const result = await response.json();
  assert.equal(result.code, 'NOT_FOUND');
  assert.equal(result.message, 'Network session not found');
  assert.equal(result.error, result.message);
  assert.equal(result.recoverable, true);
});

test('lists active network sessions for UI restoration', async () => {
  const response = await fetch(`${agentBaseUrl}/api/network/sessions`);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.ok(Array.isArray(result.sessions));
});

test('runs a real TCP loopback debugging session', async () => {
  const echoServer = net.createServer(socket => socket.pipe(socket));
  echoServer.listen(0, '127.0.0.1');
  await once(echoServer, 'listening');
  const echoAddress = echoServer.address();
  assert.equal(typeof echoAddress, 'object');

  try {
    const createdResponse = await fetch(`${agentBaseUrl}/api/network/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'tcp', host: '127.0.0.1', port: echoAddress.port, connectTimeoutMs: 250 }),
    });
    assert.equal(createdResponse.status, 201);
    const created = await createdResponse.json();
    assert.equal(created.connectTimeoutMs, 1000);
    assert.equal(created.frameMode, 'raw');
    assert.equal(created.frameGapMs, 30);

    let current;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const response = await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`);
      current = await response.json();
      if (current.state === 'connected') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(current.state, 'connected');

    const sendResponse = await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ encoding: 'hex', data: 'DE AD BE EF' }),
    });
    assert.equal(sendResponse.status, 200);

    for (let attempt = 0; attempt < 30; attempt += 1) {
      const response = await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`);
      current = await response.json();
      if (current.events.some(event => event.direction === 'rx')) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(current.events.some(event => event.direction === 'tx' && event.hex === 'DE AD BE EF'));
    assert.ok(current.events.some(event => event.direction === 'rx' && event.hex === 'DE AD BE EF'));
    assert.equal(current.txBytes, 4);
    assert.equal(current.rxBytes, 4);
    await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`, { method: 'DELETE' });
  } finally {
    await new Promise(resolve => echoServer.close(resolve));
  }
});

test('reassembles TCP line frames across reads and flushes trailing evidence on close', async () => {
  let sourceSocket;
  const sourceServer = net.createServer(socket => { sourceSocket = socket; });
  sourceServer.listen(0, '127.0.0.1'); await once(sourceServer, 'listening');
  const sourceAddress = sourceServer.address(); assert.equal(typeof sourceAddress, 'object');
  try {
    const createdResponse = await fetch(`${agentBaseUrl}/api/network/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'tcp', mode: 'client', host: '127.0.0.1', port: sourceAddress.port, frameMode: 'line', frameGapMs: 30 }) });
    assert.equal(createdResponse.status, 201); const created = await createdResponse.json(); assert.equal(created.frameMode, 'line');
    for (let attempt = 0; attempt < 30 && !sourceSocket; attempt += 1) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(sourceSocket); sourceSocket.write('HEAD'); await new Promise(resolve => setTimeout(resolve, 10)); sourceSocket.write('BODY\nTAIL');
    let current;
    for (let attempt = 0; attempt < 30; attempt += 1) { current = await (await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`)).json(); if (current.events.some(event => event.direction === 'rx')) break; await new Promise(resolve => setTimeout(resolve, 20)); }
    assert.deepEqual(current.events.filter(event => event.direction === 'rx').map(event => event.text), ['HEADBODY\n']); assert.equal(current.rxBytes, 13);
    sourceSocket.end(); await once(sourceSocket, 'close');
    for (let attempt = 0; attempt < 30; attempt += 1) { current = await (await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`)).json(); if (current.state === 'closed') break; await new Promise(resolve => setTimeout(resolve, 20)); }
    assert.deepEqual(current.events.filter(event => event.direction === 'rx').map(event => event.text), ['HEADBODY\n', 'TAIL']);
    await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`, { method: 'DELETE' });
  } finally { if (sourceSocket && !sourceSocket.destroyed) sourceSocket.destroy(); await new Promise(resolve => sourceServer.close(resolve)); }
});

test('groups TCP receive bursts by a bounded idle interval', async () => {
  let sourceSocket;
  const sourceServer = net.createServer(socket => { sourceSocket = socket; });
  sourceServer.listen(0, '127.0.0.1'); await once(sourceServer, 'listening');
  const sourceAddress = sourceServer.address(); assert.equal(typeof sourceAddress, 'object');
  try {
    const createdResponse = await fetch(`${agentBaseUrl}/api/network/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'tcp', mode: 'client', host: '127.0.0.1', port: sourceAddress.port, frameMode: 'idle', frameGapMs: 40 }) });
    const created = await createdResponse.json(); assert.equal(created.frameGapMs, 40);
    for (let attempt = 0; attempt < 30 && !sourceSocket; attempt += 1) await new Promise(resolve => setTimeout(resolve, 10));
    sourceSocket.write('ONE'); await new Promise(resolve => setTimeout(resolve, 10)); sourceSocket.write('TWO');
    let current;
    for (let attempt = 0; attempt < 30; attempt += 1) { current = await (await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`)).json(); if (current.events.some(event => event.direction === 'rx')) break; await new Promise(resolve => setTimeout(resolve, 20)); }
    assert.deepEqual(current.events.filter(event => event.direction === 'rx').map(event => event.text), ['ONETWO']); assert.equal(current.rxBytes, 6);
    await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`, { method: 'DELETE' });
  } finally { if (sourceSocket && !sourceSocket.destroyed) sourceSocket.destroy(); await new Promise(resolve => sourceServer.close(resolve)); }
});

test('bounds an unterminated TCP frame and records forced framing evidence', async () => {
  let sourceSocket;
  const sourceServer = net.createServer(socket => { sourceSocket = socket; });
  sourceServer.listen(0, '127.0.0.1'); await once(sourceServer, 'listening');
  const sourceAddress = sourceServer.address(); assert.equal(typeof sourceAddress, 'object');
  try {
    const created = await (await fetch(`${agentBaseUrl}/api/network/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'tcp', mode: 'client', host: '127.0.0.1', port: sourceAddress.port, frameMode: 'line' }) })).json();
    for (let attempt = 0; attempt < 30 && !sourceSocket; attempt += 1) await new Promise(resolve => setTimeout(resolve, 10));
    sourceSocket.write(Buffer.concat([Buffer.alloc(65_537, 0x41), Buffer.from('\n')]));
    let current;
    for (let attempt = 0; attempt < 50; attempt += 1) { current = await (await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`)).json(); if (current.events.some(event => event.direction === 'system' && /65536/.test(event.text)) && current.events.filter(event => event.direction === 'rx').length === 2) break; await new Promise(resolve => setTimeout(resolve, 20)); }
    assert.deepEqual(current.events.filter(event => event.direction === 'rx').map(event => event.byteLength), [65_536, 2]); assert.equal(current.rxBytes, 65_538); assert.ok(current.events.some(event => event.direction === 'system' && /强制分帧/.test(event.text)));
    await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`, { method: 'DELETE' });
  } finally { if (sourceSocket && !sourceSocket.destroyed) sourceSocket.destroy(); await new Promise(resolve => sourceServer.close(resolve)); }
});

test('runs a TCP server debugging session', async () => {
  const reservation = net.createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const reservedAddress = reservation.address(); assert.equal(typeof reservedAddress, 'object'); const listenPort = reservedAddress.port;
  await new Promise(resolve => reservation.close(resolve));
  const createdResponse = await fetch(`${agentBaseUrl}/api/network/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'tcp', mode: 'server', host: '127.0.0.1', port: listenPort, frameMode: 'line' }) });
  assert.equal(createdResponse.status, 201); const created = await createdResponse.json();
  let current;
  for (let attempt = 0; attempt < 30; attempt += 1) { current = await (await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`)).json(); if (current.state === 'connected') break; await new Promise(resolve => setTimeout(resolve, 20)); }
  assert.equal(current.mode, 'server'); assert.equal(current.state, 'connected');
  const first = net.createConnection({ host: '127.0.0.1', port: listenPort }), second = net.createConnection({ host: '127.0.0.1', port: listenPort });
  await Promise.all([once(first, 'connect'), once(second, 'connect')]);
  first.write('from-'); second.write('from-'); await new Promise(resolve => setTimeout(resolve, 10)); first.write('first\n'); second.write('second\n');
  for (let attempt = 0; attempt < 30; attempt += 1) { current = await (await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`)).json(); if (current.peers?.length === 2 && current.events.filter(event => event.direction === 'rx').length >= 2) break; await new Promise(resolve => setTimeout(resolve, 20)); }
  assert.equal(current.peers.length, 2); assert.ok(current.peers.every(peer => peer.connected && peer.rxBytes > 0));
  const receivedByPeer = new Map(current.events.filter(event => event.direction === 'rx').map(event => [event.peer, event.text]));
  assert.equal(receivedByPeer.get(current.peers.find(peer => peer.port === first.localPort).id), 'from-first\n'); assert.equal(receivedByPeer.get(current.peers.find(peer => peer.port === second.localPort).id), 'from-second\n');
  const selectedPeer = current.peers.find(peer => peer.port === second.localPort); assert.ok(selectedPeer);
  let unexpected = ''; first.on('data', data => { unexpected += data.toString(); });
  const reply = once(second, 'data');
  const sent = await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ encoding: 'text', data: 'from-server', peer: selectedPeer.id }) });
  assert.equal(sent.status, 200); assert.deepEqual((await sent.json()).targets, [selectedPeer.id]);
  const [replyData] = await reply; assert.equal(replyData.toString(), 'from-server');
  await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(unexpected, '');
  current = await (await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`)).json(); assert.equal(current.peers.find(peer => peer.id === selectedPeer.id).txBytes, 11);
  first.destroy(); second.destroy(); await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`, { method: 'DELETE' });
});

test('runs a real UDP loopback debugging session', async () => {
  const echoServer = dgram.createSocket('udp4');
  echoServer.on('message', (message, peer) => echoServer.send(message, peer.port, peer.address));
  echoServer.bind(0, '127.0.0.1');
  await once(echoServer, 'listening');
  const echoAddress = echoServer.address();

  try {
    const createdResponse = await fetch(`${agentBaseUrl}/api/network/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'udp', host: '127.0.0.1', port: echoAddress.port, localPort: 0 }),
    });
    assert.equal(createdResponse.status, 201);
    const created = await createdResponse.json();

    let current;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const response = await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`);
      current = await response.json();
      if (current.state === 'connected') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(current.state, 'connected');

    const sendResponse = await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ encoding: 'text', data: 'udp-echo' }),
    });
    assert.equal(sendResponse.status, 200);

    for (let attempt = 0; attempt < 30; attempt += 1) {
      const response = await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`);
      current = await response.json();
      if (current.events.some(event => event.direction === 'rx')) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(current.events.some(event => event.direction === 'rx' && event.text === 'udp-echo'));
    assert.equal(current.rxBytes, 8);
    assert.equal(current.txBytes, 8);
    await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`, { method: 'DELETE' });
  } finally {
    await new Promise(resolve => echoServer.close(resolve));
  }
});

test('runs a UDP server debugging session and sends to a selected peer', async () => {
  const reservation = dgram.createSocket('udp4'); reservation.bind(0, '127.0.0.1'); await once(reservation, 'listening'); const listenPort = reservation.address().port; reservation.close(); await once(reservation, 'close');
  const createdResponse = await fetch(`${agentBaseUrl}/api/network/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'udp', mode: 'server', host: '127.0.0.1', port: listenPort }) });
  assert.equal(createdResponse.status, 201); const created = await createdResponse.json();
  let current;
  for (let attempt = 0; attempt < 30; attempt += 1) { current = await (await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`)).json(); if (current.state === 'connected') break; await new Promise(resolve => setTimeout(resolve, 20)); }
  assert.equal(current.mode, 'server'); assert.equal(current.state, 'connected');
  const first = dgram.createSocket('udp4'), second = dgram.createSocket('udp4'); first.bind(0, '127.0.0.1'); second.bind(0, '127.0.0.1'); await Promise.all([once(first, 'listening'), once(second, 'listening')]);
  first.send(Buffer.from('udp-first'), listenPort, '127.0.0.1'); second.send(Buffer.from('udp-second'), listenPort, '127.0.0.1');
  for (let attempt = 0; attempt < 30; attempt += 1) { current = await (await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`)).json(); if (current.peers?.length === 2) break; await new Promise(resolve => setTimeout(resolve, 20)); }
  assert.equal(current.peers.length, 2); const selectedPeer = current.peers.find(peer => peer.port === second.address().port); assert.ok(selectedPeer);
  let unexpected = ''; first.on('message', data => { unexpected += data.toString(); });
  const reply = once(second, 'message'); const sent = await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ encoding: 'text', data: 'udp-server', peer: selectedPeer.id }) }); assert.equal(sent.status, 200); assert.deepEqual((await sent.json()).targets, [selectedPeer.id]); const [replyData] = await reply; assert.equal(replyData.toString(), 'udp-server');
  await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(unexpected, '');
  first.close(); second.close(); await Promise.all([once(first, 'close'), once(second, 'close')]); await fetch(`${agentBaseUrl}/api/network/sessions/${created.id}`, { method: 'DELETE' });
});

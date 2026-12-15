import http from 'http';
import { SerialPort } from 'serialport';
import { spawn } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { URL, pathToFileURL } from 'url';
import { AGENT_PROTOCOL_VERSION, listAgentCapabilities, validateAgentContract } from '../contracts/agent-api.js';
import { createHttpBoundary } from './server/http.js';
import { AgentRouter } from './server/router.js';
import { createAiDiscovery } from './server/ai-discovery.js';
import { createForwardProxy } from './server/forward-proxy.js';
import { createBuildService, createBuildCommand, parseBuildDiagnostic } from './server/build-service.js';
import { scanProjectDirectory } from './server/project-scanner.js';
import { createProjectDirectoryService } from './server/project-directory-service.js';
import { createProjectConstraintAuditor } from './server/project-constraint-auditor.js';
import { createProjectConstraintAdapterRegistry } from './server/project-constraint-adapters.js';
import { createProjectConstraintPlanner } from './server/project-constraint-planner.js';
import { createProjectConstraintOperationService } from './server/project-constraint-operations.js';
import { createProjectConstraintInstaller } from './server/project-constraint-installer.js';
import { createDirectoryBrowserService } from './server/directory-browser-service.js';
import { createFileSelectionService } from './server/file-selection-service.js';
import { createProjectBindingService } from './server/project-binding-service.js';
import { createProjectPathService } from './server/project-path-service.js';
import { createProjectInspectionService } from './server/project-inspection-service.js';
import { createElfAnalysisService } from './server/elf-analysis-service.js';
import { createSerialSessionService, receiveSerialData, validateSerialOptions } from './server/serial-session-service.js';
import { createNetworkSessionService, decodeNetworkPayload, validateHostAndPort } from './server/network-session-service.js';
import { createSoftwareEnvironmentService, extractSoftwareVersion, validateArchiveEntries, validateInstallManifest } from './server/software-environment-service.js';
import { classifySerialDriverDevice, createSerialDriverService, extractUsbHardwareIdentity, parsePnpUtilProblemDevices } from './server/serial-driver-service.js';
import { createAgentLogger } from './server/agent-logger.js';
import { createPartDocumentService, extractOfficialDocuments } from './server/part-document-service.js';
import { createPartDetailService } from './server/part-detail-service.js';
import { createConstraintHubService } from './server/constraint-hub-service.js';
import { createConstraintPackageStore } from './server/constraint-package-store.js';
import { resolveAgentDataRoot } from './server/agent-data-root.js';
import { registerAiServiceRoutes } from './routes/ai-services.js';
import { registerBuildArtifactRoutes } from './routes/build-artifacts.js';
import { registerBuildRoutes } from './routes/build.js';
import { registerEnvironmentRoutes } from './routes/environment.js';
import { registerFileAnalysisRoutes } from './routes/files-analysis.js';
import { registerNetworkSessionRoutes } from './routes/network-sessions.js';
import { registerPartRoutes } from './routes/parts.js';
import { registerSerialSessionRoutes } from './routes/serial-sessions.js';
import { registerSerialSystemRoutes } from './routes/serial-system.js';
import { registerConstraintHubRoutes } from './routes/constraint-hub.js';
import { createAiCliService } from './server/ai-cli-service.js';
import { createAiCliCredentialStore } from './server/ai-cli-credential-store.js';
import { registerAiCliRoutes } from './routes/ai-cli.js';
import { registerProjectInspectionRoutes } from './routes/project-inspections.js';

const PORT = process.env.EMBEDKIT_PROXY_PORT || 9999;
const HOST = process.env.EMBEDKIT_PROXY_HOST || '127.0.0.1';
const AGENT_VERSION = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;
const MAX_REQUEST_BYTES = Number(process.env.EMBEDKIT_MAX_REQUEST_BYTES || 2 * 1024 * 1024);
const MAX_AI_PROXY_REQUEST_BYTES = Number(process.env.EMBEDKIT_MAX_AI_PROXY_REQUEST_BYTES || process.env.EMBEDKIT_MAX_REQUEST_BYTES || 18 * 1024 * 1024);
const MAX_NETWORK_SESSIONS = 16;
const MAX_NETWORK_EVENTS = 2000;
const MAX_NETWORK_PEERS = 64;
const MAX_NETWORK_FRAME_BYTES = 64 * 1024;
const DEFAULT_NETWORK_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_NETWORK_FRAME_GAP_MS = 30;
const MAX_SERIAL_SESSIONS = 16;
const MAX_ARTIFACT_HASH_JOBS = 2;
const MAX_FILE_SELECTIONS = 32;
const MAX_SELECTED_FILE_BYTES = Number(process.env.EMBEDKIT_MAX_SELECTED_FILE_BYTES || 512 * 1024 * 1024);
const MAX_FILE_CHUNK_BYTES = 256 * 1024;
const FILE_SELECTION_TTL_MS = 15 * 60 * 1000;
const SOFTWARE_DETECTION_TIMEOUT_MS = 4000;
const SOFTWARE_VERSION_OUTPUT_LIMIT = 16 * 1024;
const MAX_INSTALL_JOBS = 20;
const MAX_ACTIVE_INSTALL_JOBS = 2;
const MAX_INSTALL_DOWNLOAD_BYTES = 128 * 1024 * 1024;
const SERIAL_STATE_FILE = process.env.EMBEDKIT_SERIAL_STATE_FILE || join(process.cwd(), '.embedkit-state', 'serial-sessions.json');
const NETWORK_STATE_FILE = process.env.EMBEDKIT_NETWORK_STATE_FILE || join(process.cwd(), '.embedkit-state', 'network-sessions.json');
const AGENT_LOG_FILE = process.env.EMBEDKIT_AGENT_LOG_FILE || join(process.cwd(), '.embedkit-state', 'agent.log');
const AGENT_LOG_MAX_BYTES = Number(process.env.EMBEDKIT_AGENT_LOG_MAX_BYTES || 1024 * 1024);
const SOFTWARE_INSTALLATION_STATE_FILE = process.env.EMBEDKIT_SOFTWARE_STATE_FILE || join(process.cwd(), '.embedkit-state', 'software-installations.json');
const PART_DOCUMENT_MAX_HTML_BYTES = 2 * 1024 * 1024;
const PART_DOCUMENT_MAX_PDF_BYTES = 50 * 1024 * 1024;
const PART_DOCUMENT_MAX_RESULTS = 24;
const PART_DOCUMENT_CACHE_TTL_MS = 10 * 60 * 1000;
const AGENT_DATA_ROOT = resolveAgentDataRoot();
const PROJECT_BINDING_STATE_FILE = process.env.EMBEDKIT_PROJECT_BINDING_STATE_FILE || join(AGENT_DATA_ROOT, 'project-bindings.json');
const LEGACY_PROJECT_BINDING_STATE_FILE = join(process.cwd(), '.embedkit-state', 'project-bindings.json');
const PROJECT_INSPECTION_STATE_FILE = process.env.EMBEDKIT_PROJECT_INSPECTION_STATE_FILE || join(AGENT_DATA_ROOT, 'project-inspections', 'state.v1.json');
const bundledConstraintRoot = join(import.meta.dirname, '..', 'constraints', 'project-template');
const sourceConstraintRoot = join(import.meta.dirname, '..', 'project_files', 'docs', '嵌入式开发', 'V6.0_本地启动包', 'AI-Embedded-Constraints-V6-Runtime-MD');
const PROJECT_CONSTRAINT_SOURCE = existsSync(bundledConstraintRoot) ? bundledConstraintRoot : sourceConstraintRoot;
const systemSerialAdapter = {
  list: () => SerialPort.list(),
  create: options => new SerialPort(options),
};
const { detectServers } = createAiDiscovery();

function runPickerProcess(executable, args) {
  return new Promise((resolvePicker, reject) => {
    const child = spawn(executable, args, { windowsHide: false, shell: false });
    let stdout = '', stderr = '', finished = false;
    const timer = setTimeout(() => { if (!finished) child.kill(); }, 5 * 60 * 1000);
    const finish = (error, value) => { if (finished) return; finished = true; clearTimeout(timer); if (error) reject(error); else resolvePicker(value); };
    child.stdout.on('data', data => { stdout += data.toString(); });
    child.stderr.on('data', data => { stderr += data.toString(); });
    child.on('error', error => finish(error));
    child.on('close', code => {
      const path = stdout.trim();
      if (path) finish(null, { cancelled: false, path });
      else if (code === 0 || code === 1) finish(null, { cancelled: true });
      else finish(new Error(stderr.trim() || `System picker exited with code ${code}`));
    });
  });
}

function discoverDirectoryRoots() {
  if (process.platform !== 'win32') return Promise.resolve([{ path: '/', name: '/' }]);
  return new Promise((resolveRoots, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[IO.DriveInfo]::GetDrives() | Where-Object {$_.IsReady} | ForEach-Object {$_.RootDirectory.FullName}'], { windowsHide: true, shell: false });
    let stdout = '', stderr = '', finished = false;
    const timer = setTimeout(() => { if (!finished) child.kill(); }, 5000);
    const finish = (error, value) => { if (finished) return; finished = true; clearTimeout(timer); if (error) reject(error); else resolveRoots(value); };
    child.stdout.on('data', data => { stdout += data.toString(); }); child.stderr.on('data', data => { stderr += data.toString(); }); child.on('error', error => finish(error));
    child.on('close', code => code === 0 ? finish(null, stdout.split(/\r?\n/).map(path => path.trim()).filter(Boolean).map(path => ({ path, name: path }))) : finish(new Error(stderr.trim() || `Drive discovery exited with code ${code}`)));
  });
}

function windowsPickerScript(dialogSetup, selectedProperty) {
  return `Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; $owner=New-Object System.Windows.Forms.Form; $owner.TopMost=$true; $owner.ShowInTaskbar=$false; $owner.FormBorderStyle='FixedToolWindow'; $owner.StartPosition='CenterScreen'; $owner.Size=New-Object System.Drawing.Size(1,1); $owner.Opacity=0.01; $d=${dialogSetup}; try{$owner.Show();$owner.Activate();if($d.ShowDialog($owner)-eq 'OK'){[Console]::Out.Write($d.${selectedProperty})}}finally{$d.Dispose();$owner.Close();$owner.Dispose()}`;
}

const systemFilePickerAdapter = {
  select: ({ kind, purpose }) => {
    if (process.platform === 'win32') {
      const script = kind === 'directory'
        ? windowsPickerScript("New-Object System.Windows.Forms.FolderBrowserDialog -Property @{Description='Select an embedded project directory';ShowNewFolderButton=$true}", 'SelectedPath')
        : purpose === 'serial-driver-inf'
          ? windowsPickerScript("New-Object System.Windows.Forms.OpenFileDialog -Property @{Title='Select an extracted Windows serial driver INF';Filter='Windows driver INF|*.inf'}", 'FileName')
          : windowsPickerScript("New-Object System.Windows.Forms.OpenFileDialog -Property @{Title='Select an embedded development file';Filter='Embedded files|*.map;*.elf;*.axf;*.out;*.bin;*.hex;*.srec;*.s19|All files|*.*'}", 'FileName');
      return runPickerProcess('powershell.exe', ['-NoProfile', '-STA', '-Command', script]);
    }
    if (process.platform === 'darwin') return runPickerProcess('osascript', ['-e', kind === 'directory' ? 'POSIX path of (choose folder with prompt "Select an embedded project directory")' : 'POSIX path of (choose file with prompt "Select an embedded development file")']);
    return runPickerProcess('zenity', ['--file-selection', ...(kind === 'directory' ? ['--directory'] : []), '--title', kind === 'directory' ? 'Select an embedded project directory' : 'Select an embedded development file']);
  },
};

export function configureSerialAdapter(adapter) {
  serialSessionService.configureAdapter(adapter || systemSerialAdapter);
}

export function configureFilePickerAdapter(adapter) {
  fileSelectionService.configurePicker(adapter || systemFilePickerAdapter);
}

async function scanSelectedProject(selectionId, bindingId, options) {
  const path = bindingId ? (await projectBindingService.resolve(bindingId)).path : fileSelectionService.getSelection(selectionId, 'directory').path;
  return scanProjectDirectory(path, options);
}

const agentLogger = createAgentLogger({ file: AGENT_LOG_FILE, maxBytes: AGENT_LOG_MAX_BYTES });
const allowedOrigins = new Set((process.env.EMBEDKIT_ALLOWED_ORIGINS || 'http://localhost:3000,http://127.0.0.1:3000,https://sunsgn.github.io')
  .split(',').map(value => value.trim()).filter(Boolean));
const allowedTargets = new Set((process.env.EMBEDKIT_ALLOWED_TARGETS || [
  'http://localhost:11434',
  'http://127.0.0.1:11434',
  'http://localhost:1234',
  'http://127.0.0.1:1234',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:3123',
  'http://127.0.0.1:3123',
  'http://localhost:1337',
  'http://127.0.0.1:1337',
  'http://localhost:4891',
  'http://127.0.0.1:4891',
  'http://localhost:5000',
  'http://127.0.0.1:5000',
  'http://localhost:5001',
  'http://127.0.0.1:5001',
  'http://localhost:7860',
  'http://127.0.0.1:7860',
  'http://localhost:8000',
  'http://127.0.0.1:8000',
  'http://localhost:8080',
  'http://127.0.0.1:8080',
].join(',')).split(',').map(value => value.trim()).filter(Boolean));

const httpBoundary = createHttpBoundary({ allowedOrigins, maxRequestBytes: MAX_REQUEST_BYTES });
const aiProxyHttpBoundary = createHttpBoundary({ allowedOrigins, maxRequestBytes: MAX_AI_PROXY_REQUEST_BYTES });
export const isAllowedOrigin = httpBoundary.isAllowedOrigin;
const setCORS = httpBoundary.setCors;
const jsonRes = httpBoundary.jsonResponse;

export function validateProxyTarget(targetUrl) {
  let target;
  try {
    target = new URL(targetUrl);
  } catch {
    throw new Error('Invalid proxy target URL');
  }
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
    throw new Error('Only credential-free HTTP(S) targets are allowed');
  }
  if (!allowedTargets.has(target.origin)) {
    throw new Error(`Proxy target is not allowed: ${target.origin}`);
  }
  return target;
}

const readJSONBody = httpBoundary.readJsonBody;
const proxyRequest = createForwardProxy({
  validateTarget: validateProxyTarget,
  readRequestBody: aiProxyHttpBoundary.readRequestBody,
  jsonResponse: jsonRes,
});

const fileSelectionService = createFileSelectionService({
  picker: systemFilePickerAdapter,
  maxSelections: MAX_FILE_SELECTIONS,
  maxFileBytes: MAX_SELECTED_FILE_BYTES,
  maxChunkBytes: MAX_FILE_CHUNK_BYTES,
  ttlMs: FILE_SELECTION_TTL_MS,
});
const projectBindingService = createProjectBindingService({ stateFile: PROJECT_BINDING_STATE_FILE, legacyStateFiles: [LEGACY_PROJECT_BINDING_STATE_FILE] });
const projectPathService = createProjectPathService({ resolveProjectBinding: projectBindingService.resolve });
const aiCliCredentialStore = createAiCliCredentialStore({ stateRoot: join(AGENT_DATA_ROOT, 'ai-cli-credentials') });
const aiCliService = createAiCliService({ getDirectorySelection: fileSelectionService.getSelection, resolveProjectBinding: projectBindingService.resolve, credentialStore: aiCliCredentialStore });
const inspectionAiSessions = new Map();
const projectInspectionService = createProjectInspectionService({
  stateFile: PROJECT_INSPECTION_STATE_FILE,
  resolveProjectBinding: projectBindingService.resolve,
  scanProject: scanProjectDirectory,
  executeAiTask: async (task, isCancelled) => {
    const session = await aiCliService.createSession({ toolId: task.toolId, projectBindingId: task.bindingId, model: task.model || '' });
    inspectionAiSessions.set(task.id, session.id);
    try {
      if (isCancelled()) throw Object.assign(new Error('巡检流程已停止'), { code: 'AI_CLI_CANCELLED' });
      const result = await aiCliService.sendMessage(session.id, task.prompt, task.idleTimeoutMs, task.accessMode);
      return { sessionId: session.id, content: result.message.content };
    } finally { inspectionAiSessions.delete(task.id); aiCliService.close(session.id); }
  },
  cancelAiTask: taskId => { const sessionId = inspectionAiSessions.get(taskId); return sessionId ? aiCliService.cancel(sessionId) : false; },
});
const projectDirectoryService = createProjectDirectoryService({ getSelection: fileSelectionService.getSelection, createSelection: fileSelectionService.createSelection });
const projectConstraintAuditor = createProjectConstraintAuditor({ sourceRoot: PROJECT_CONSTRAINT_SOURCE, getSelection: fileSelectionService.getSelection, toolVersion: AGENT_VERSION });
const projectConstraintAdapterRegistry = createProjectConstraintAdapterRegistry();
const projectConstraintPlanner = createProjectConstraintPlanner({ sourceRoot: PROJECT_CONSTRAINT_SOURCE, getSelection: fileSelectionService.getSelection, resolveAuditContext: projectConstraintAuditor.resolveContext, adapterRegistry: projectConstraintAdapterRegistry });
let projectConstraintOperations;
const getProjectConstraintOperations = () => {
  if (!projectConstraintOperations) projectConstraintOperations = createProjectConstraintOperationService({ stateRoot: process.env.EMBEDKIT_CONSTRAINT_OPERATION_ROOT || join(AGENT_DATA_ROOT, 'constraint-integrations'), resolvePlanContext: projectConstraintPlanner.resolveContext });
  return projectConstraintOperations;
};
const projectConstraintInstaller = createProjectConstraintInstaller({ sourceRoot: PROJECT_CONSTRAINT_SOURCE, getSelection: fileSelectionService.getSelection });
const directoryBrowserService = createDirectoryBrowserService({ getRoots: discoverDirectoryRoots, createSelection: fileSelectionService.createSelection, resolveInitialBinding: projectBindingService.resolve });
const elfAnalysisService = createElfAnalysisService({ getSelection: fileSelectionService.getSelection });
const serialDriverService = createSerialDriverService({
  listPorts: systemSerialAdapter.list,
  getSelection: fileSelectionService.getSelection,
});
const partDocumentService = createPartDocumentService({
  agentVersion: AGENT_VERSION,
  maxHtmlBytes: PART_DOCUMENT_MAX_HTML_BYTES,
  maxPdfBytes: PART_DOCUMENT_MAX_PDF_BYTES,
  maxResults: PART_DOCUMENT_MAX_RESULTS,
  cacheTtlMs: PART_DOCUMENT_CACHE_TTL_MS,
});
const partDetailService = createPartDetailService();
const softwareEnvironmentService = createSoftwareEnvironmentService({
  stateFile: SOFTWARE_INSTALLATION_STATE_FILE,
  getDirectorySelection: fileSelectionService.getSelection,
  agentVersion: AGENT_VERSION,
  maxDownloadBytes: MAX_INSTALL_DOWNLOAD_BYTES,
  maxJobs: MAX_INSTALL_JOBS,
  maxActiveJobs: MAX_ACTIVE_INSTALL_JOBS,
  detectionTimeoutMs: SOFTWARE_DETECTION_TIMEOUT_MS,
  outputLimit: SOFTWARE_VERSION_OUTPUT_LIMIT,
});
const serialSessionService = createSerialSessionService({
  adapter: systemSerialAdapter,
  stateFile: SERIAL_STATE_FILE,
  maxSessions: MAX_SERIAL_SESSIONS,
  maxEvents: MAX_NETWORK_EVENTS,
});
const networkSessionService = createNetworkSessionService({
  stateFile: NETWORK_STATE_FILE,
  maxSessions: MAX_NETWORK_SESSIONS,
  maxEvents: MAX_NETWORK_EVENTS,
  maxPeers: MAX_NETWORK_PEERS,
  maxFrameBytes: MAX_NETWORK_FRAME_BYTES,
  defaultConnectTimeoutMs: DEFAULT_NETWORK_CONNECT_TIMEOUT_MS,
  defaultFrameGapMs: DEFAULT_NETWORK_FRAME_GAP_MS,
});
const buildService = createBuildService({
  createSelection: fileSelectionService.createSelection,
  maxHashJobs: MAX_ARTIFACT_HASH_JOBS,
  maxArtifactBytes: MAX_SELECTED_FILE_BYTES,
});
const constraintPackageStore = createConstraintPackageStore({ rootDir: join(AGENT_DATA_ROOT, 'constraint-hub'), getSelection: fileSelectionService.getSelection });
const constraintHubService = createConstraintHubService({ candidateEnabled: process.env.EMBEDKIT_CONSTRAINT_CANDIDATE_PREVIEW === '1', packageStore: constraintPackageStore });

export { createBuildCommand, parseBuildDiagnostic };
export { scanProjectDirectory };
export { receiveSerialData, validateSerialOptions };
export { decodeNetworkPayload, validateHostAndPort };
export { extractSoftwareVersion, validateArchiveEntries, validateInstallManifest };
export { classifySerialDriverDevice, extractUsbHardwareIdentity, parsePnpUtilProblemDevices };
export { extractOfficialDocuments };
export const configureInstallManifestRegistry = manifests => softwareEnvironmentService.configureManifests(manifests);
export const configureSoftwareInstallerAdapter = adapter => softwareEnvironmentService.configureInstaller(adapter);
export const detectDevelopmentSoftware = () => softwareEnvironmentService.detect();
export const configureSerialDriverAdapter = adapter => serialDriverService.configureAdapter(adapter);
export const scanSerialDriverDevices = () => serialDriverService.scan();
export const installSelectedSerialDriver = options => serialDriverService.install(options);
export const configurePartDocumentFetcher = fetcher => partDocumentService.configureFetcher(fetcher);
export const configurePartDocumentBinaryFetcher = fetcher => partDocumentService.configureBinaryFetcher(fetcher);
export const validateOfficialPartDocumentUrl = value => partDocumentService.validateUrl(value);
export const readOfficialPartDocument = value => partDocumentService.read(value);
export const discoverOfficialPartDocuments = options => partDocumentService.discover(options);
export const authorizeBuildArtifact = (job, indexValue) => buildService.authorizeArtifact(job, indexValue);
export const hashBuildArtifact = (job, indexValue) => buildService.hashArtifact(job, indexValue);

const agentRouter = new AgentRouter().register({
  id: 'agent.status', method: 'GET', path: '/api/agent/status',
  handler: async ({ res }) => jsonRes(res, 200, { available: true, name: 'EmbedKit Local Agent', version: AGENT_VERSION, protocolVersion: AGENT_PROTOCOL_VERSION, uptimeSeconds: Math.floor(process.uptime()), serialSessions: serialSessionService.size(), networkSessions: networkSessionService.size(), buildJobs: buildService.size(), capabilities: listAgentCapabilities(process.platform) }),
});
registerAiServiceRoutes(agentRouter, { jsonResponse: jsonRes, detectServers, proxyRequest });
registerConstraintHubRoutes(agentRouter, { jsonResponse: jsonRes, readJsonBody: readJSONBody, service: constraintHubService });
registerAiCliRoutes(agentRouter, { jsonResponse: jsonRes, readBody: readJSONBody, service: aiCliService });
registerProjectInspectionRoutes(agentRouter, { jsonResponse: jsonRes, readBody: readJSONBody, service: projectInspectionService });
registerPartRoutes(agentRouter, { jsonResponse: jsonRes, discoverDocuments: partDocumentService.discover, readDocument: partDocumentService.read, readPartDetails: partDetailService.lookup, maxDocumentResults: PART_DOCUMENT_MAX_RESULTS });
registerFileAnalysisRoutes(agentRouter, {
  jsonResponse: jsonRes,
  readJsonBody: readJSONBody,
  selectPath: async req => fileSelectionService.selectPath(await readJSONBody(req)),
  startDirectoryBrowser: directoryBrowserService.start,
  listDirectoryNode: directoryBrowserService.list,
  createDirectoryNode: directoryBrowserService.create,
  selectDirectoryNode: directoryBrowserService.select,
  closeDirectoryBrowser: directoryBrowserService.close,
  scanProject: async req => {
    const body = await readJSONBody(req);
    return scanSelectedProject(body.selectionId, body.bindingId, body);
  },
  createProjectBinding: async req => {
    const body = await readJSONBody(req);
    return projectBindingService.create(fileSelectionService.getSelection(body.selectionId, 'directory').path);
  },
  getProjectBinding: projectBindingService.get,
  openProjectPath: bindingId => projectPathService.open(bindingId),
  revokeProjectBinding: projectBindingService.revoke,
  createProjectDirectory: async req => projectDirectoryService.create(await readJSONBody(req)),
  rollbackProjectDirectory: projectDirectoryService.rollback,
  auditProjectConstraints: projectConstraintAuditor.audit,
  getProjectConstraintAudit: projectConstraintAuditor.get,
  listProjectConstraintAdapters: projectConstraintAdapterRegistry.list,
  planProjectConstraints: projectConstraintPlanner.create,
  getProjectConstraintPlan: projectConstraintPlanner.get,
  approveProjectConstraintPlan: (planId, body) => getProjectConstraintOperations().approve(planId, body),
  startProjectConstraintOperation: body => getProjectConstraintOperations().start(body),
  getProjectConstraintOperation: operationId => getProjectConstraintOperations().get(operationId),
  cancelProjectConstraintOperation: operationId => getProjectConstraintOperations().cancel(operationId),
  rollbackProjectConstraintOperation: operationId => getProjectConstraintOperations().rollback(operationId),
  listProjectConstraintRecovery: () => getProjectConstraintOperations().listRecovery(),
  resolveProjectConstraintRecovery: (operationId, body) => getProjectConstraintOperations().resolveRecovery(operationId, body),
  installProjectConstraints: async req => projectConstraintInstaller.install(await readJSONBody(req)),
  rollbackProjectConstraints: projectConstraintInstaller.rollback,
  revokeSelection: fileSelectionService.revoke,
  getSelection: fileSelectionService.getSelection,
  readChunk: fileSelectionService.readChunk,
  analyzeElf: elfAnalysisService.analyze,
  lookupElf: elfAnalysisService.lookup,
  compareElfSymbols: elfAnalysisService.compareSymbols,
  disassembleElf: elfAnalysisService.disassemble,
});
registerEnvironmentRoutes(agentRouter, {
  jsonResponse: jsonRes,
  detectInstallations: softwareEnvironmentService.detect,
  listInstallManifests: softwareEnvironmentService.listManifests,
  startInstallJob: async req => softwareEnvironmentService.startJob(await readJSONBody(req)),
  getInstallJob: softwareEnvironmentService.getJob,
  publicInstallJob: softwareEnvironmentService.publicJob,
  cancelInstallJob: softwareEnvironmentService.cancelJob,
});
registerBuildRoutes(agentRouter, {
  jsonResponse: jsonRes,
  readJsonBody: readJSONBody,
  detectEnvironment: rootPath => buildService.detectEnvironment(rootPath),
  listJobs: buildService.listJobs,
  startJob: options => buildService.startJob(options),
  getJob: buildService.getJob,
  publicJob: buildService.publicJob,
  stopJob: buildService.stopJob,
});
registerBuildArtifactRoutes(agentRouter, {
  jsonResponse: jsonRes,
  getJob: buildService.getJob,
  authorizeArtifact: buildService.authorizeArtifact,
  hashArtifact: buildService.hashArtifact,
});
registerSerialSystemRoutes(agentRouter, {
  jsonResponse: jsonRes,
  readJsonBody: readJSONBody,
  status: () => ({ available: true, activeSessions: serialSessionService.size(), maxSessions: serialSessionService.maxSessions }),
  listPorts: serialSessionService.listPorts,
  scanDrivers: serialDriverService.scan,
  installDriver: serialDriverService.install,
});
registerSerialSessionRoutes(agentRouter, {
  jsonResponse: jsonRes,
  readJsonBody: readJSONBody,
  listSessions: serialSessionService.listSessions,
  getSession: serialSessionService.getSession,
  createSession: serialSessionService.createSession,
  publicSession: serialSessionService.publicSession,
  decodePayload: decodeNetworkPayload,
  pushEvent: serialSessionService.pushEvent,
  persistSessions: serialSessionService.persist,
  closeSession: serialSessionService.closeSession,
  removeSession: serialSessionService.removeSession,
});
registerNetworkSessionRoutes(agentRouter, {
  jsonResponse: jsonRes,
  readJsonBody: readJSONBody,
  status: () => ({ available: true, protocols: ['tcp', 'udp'], modes: ['client', 'server'], activeSessions: networkSessionService.size(), maxSessions: networkSessionService.maxSessions }),
  listSessions: networkSessionService.listSessions,
  getSession: networkSessionService.getSession,
  createSession: body => networkSessionService.createSession(body.type, body.host, body.port, body.localPort, body.mode, body.connectTimeoutMs, body.frameMode, body.frameGapMs),
  publicSession: networkSessionService.publicSession,
  decodePayload: decodeNetworkPayload,
  writeTcp: networkSessionService.writeTcp,
  sendUdp: networkSessionService.sendUdp,
  pushEvent: networkSessionService.pushEvent,
  persistSessions: networkSessionService.persist,
  closeSession: networkSessionService.closeSession,
  removeSession: networkSessionService.removeSession,
});

const server = http.createServer(async (req, res) => {
  const requestUrl = new URL(req.url, `http://${req.headers.host}`);
  const pathname = requestUrl.pathname;

  setCORS(req, res);
  if (!isAllowedOrigin(req.headers.origin)) {
    jsonRes(res, 403, { error: 'Origin is not allowed' });
    return;
  }
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  if (!['GET', 'POST', 'DELETE'].includes(req.method || '')) {
    jsonRes(res, 405, { error: 'Only GET, POST and DELETE are supported' });
    return;
  }

  if (await agentRouter.dispatch({ req, res, requestUrl, pathname })) return;

  const targetUrl = requestUrl.searchParams.get('target');
  if (targetUrl) {
    await proxyRequest(req, res, targetUrl);
    return;
  }

  jsonRes(res, 404, { error: 'Unknown path. Use /api/network/*, /api/chip-details, /api/servers, /api/models, or /proxy/<url>' });
});

export function startServer({ detectAi = true, restoreSerial = true, restoreNetwork = restoreSerial, restoreInspections = restoreSerial, host = HOST, port = PORT } = {}) {
  validateAgentContract();
  agentLogger.install();
  return server.listen(port, host, async () => {
    const address = server.address();
    const listeningHost = typeof address === 'object' && address ? address.address : host;
    const listeningPort = typeof address === 'object' && address ? address.port : port;
    console.log(`\n✅ EmbedKit local proxy running on http://${listeningHost}:${listeningPort}`);
    if (restoreSerial) await serialSessionService.restore();
    if (restoreNetwork) await networkSessionService.restore();
    if (restoreInspections) await projectInspectionService.start();
    if (!detectAi) return;
    const servers = await detectServers();
    if (servers.length > 0) {
      console.log(`\n🔍 Detected local AI servers:`);
      for (const s of servers) {
        console.log(`   ${s.name} at ${s.url} — ${s.models.length} model(s)`);
        const shown = s.models.slice(0, 5);
        for (const m of shown) {
          console.log(`     • ${m.name}`);
        }
        if (s.models.length > 5) {
          console.log(`     ... and ${s.models.length - 5} more`);
        }
      }
    } else {
      console.log(`\n⚠️  No local AI servers detected. Start Ollama or LM Studio.`);
    }
    console.log(`\n在 EmbedKit 中设置端点为: http://${listeningHost}:${listeningPort}/proxy/http://localhost:11434/v1/chat/completions`);
    console.log(`\n按 Ctrl+C 停止代理\n`);
  });
}

const isMainModule = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMainModule) startServer();
